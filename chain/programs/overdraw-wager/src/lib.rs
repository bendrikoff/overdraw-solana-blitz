use solana_account_info::AccountInfo;
use solana_program_entrypoint::{entrypoint, ProgramResult};
use solana_program_error::ProgramError;
use solana_pubkey::Pubkey;
use solana_sysvar::{clock::Clock, rent::Rent, Sysvar};

entrypoint!(process);

const MAGIC: &[u8; 8] = b"ODWAGER1";
const SPACE: usize = 152;
const REFUND_DELAY: i64 = 7200;
const MAX_FUND_WINDOW: i64 = 1200;

fn seed(id: &[u8]) -> [u8; 32] {
    let mut result = [0; 32];
    let digits = b"0123456789abcdef";
    for (i, byte) in id[..16].iter().enumerate() {
        result[2*i] = digits[(byte >> 4) as usize];
        result[2*i+1] = digits[(byte & 15) as usize];
    }
    result
}

fn allocation(balance: u64, stake: u64, kind: u8) -> Result<(u64, u64),ProgramError> {
    let pot = stake.checked_mul(2).ok_or(ProgramError::ArithmeticOverflow)?;
    let rent = balance.checked_sub(pot).ok_or(ProgramError::InsufficientFunds)?;
    match kind {
        1 => Ok((balance, 0)),
        2 => Ok((rent, pot)),
        3 => Ok((balance-stake, stake)),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

fn process(program: &Pubkey, accounts: &[AccountInfo], instruction: &[u8]) -> ProgramResult {
    let [vault, first, second, signer] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    if vault.owner != program || !vault.is_writable || vault.executable || vault.data_len() != SPACE ||
       first.key == second.key || first.key == vault.key || second.key == vault.key {
        return Err(ProgramError::InvalidAccountData);
    }
    let clock = Clock::get()?.unix_timestamp;
    match instruction.first() {
        Some(0) if instruction.len() == 49 => {
            if !first.is_signer || !second.is_signer { return Err(ProgramError::MissingRequiredSignature); }
            if signer.key == first.key || signer.key == second.key || signer.key == vault.key {
                return Err(ProgramError::InvalidArgument);
            }
            let id = &instruction[1..33];
            let seeded = seed(id);
            let expected = Pubkey::create_with_seed(first.key, core::str::from_utf8(&seeded).unwrap(), program)
                .map_err(|_| ProgramError::InvalidSeeds)?;
            if vault.key != &expected { return Err(ProgramError::InvalidSeeds); }
            let stake = u64::from_le_bytes(instruction[33..41].try_into().unwrap());
            let fund_by = i64::from_le_bytes(instruction[41..49].try_into().unwrap());
            if stake == 0 || fund_by < clock || fund_by > clock.saturating_add(MAX_FUND_WINDOW) {
                return Err(ProgramError::InvalidInstructionData);
            }
            let pot = stake.checked_mul(2).ok_or(ProgramError::ArithmeticOverflow)?;
            let reserve = vault.lamports().checked_sub(pot).ok_or(ProgramError::InsufficientFunds)?;
            if !Rent::get()?.is_exempt(reserve, SPACE) { return Err(ProgramError::InsufficientFunds); }
            let mut data = vault.try_borrow_mut_data()?;
            if data.iter().any(|byte| *byte != 0) { return Err(ProgramError::AccountAlreadyInitialized); }
            data[..8].copy_from_slice(MAGIC);
            data[8..40].copy_from_slice(id);
            data[40..72].copy_from_slice(first.key.as_ref());
            data[72..104].copy_from_slice(second.key.as_ref());
            data[104..136].copy_from_slice(signer.key.as_ref());
            data[136..152].copy_from_slice(&instruction[33..49]);
        }
        Some(kind @ 1..=3) if instruction.len() == 33 => {
            if !first.is_writable || !second.is_writable { return Err(ProgramError::InvalidArgument); }
            let data = vault.try_borrow_data()?;
            if &data[..8] != MAGIC || data[8..40] != instruction[1..33] ||
               &data[40..72] != first.key.as_ref() || &data[72..104] != second.key.as_ref() {
                return Err(ProgramError::InvalidAccountData);
            }
            let stake = u64::from_le_bytes(data[136..144].try_into().unwrap());
            let fund_by = i64::from_le_bytes(data[144..152].try_into().unwrap());
            let expired = clock >= fund_by.saturating_add(REFUND_DELAY);
            if expired {
                if *kind != 3 { return Err(ProgramError::InvalidInstructionData); }
            } else if !signer.is_signer || signer.key.as_ref() != &data[104..136] {
                return Err(ProgramError::MissingRequiredSignature);
            }
            drop(data);
            let (a,b) = allocation(vault.lamports(),stake,*kind)?;
            let a_balance=first.lamports().checked_add(a).ok_or(ProgramError::ArithmeticOverflow)?;
            let b_balance=second.lamports().checked_add(b).ok_or(ProgramError::ArithmeticOverflow)?;
            **vault.try_borrow_mut_lamports()? = 0;
            **first.try_borrow_mut_lamports()? = a_balance;
            **second.try_borrow_mut_lamports()? = b_balance;
            vault.resize(0)?;
            vault.assign(&Pubkey::default());
        }
        _ => return Err(ProgramError::InvalidInstructionData),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_pot_and_rent_are_returned_to_the_committed_players() {
        assert_eq!(allocation(225,100,1).unwrap(),(225,0));
        assert_eq!(allocation(225,100,2).unwrap(),(25,200));
        assert_eq!(allocation(225,100,3).unwrap(),(125,100));
        assert!(allocation(199,100,1).is_err());
        assert!(allocation(u64::MAX,u64::MAX,1).is_err());
        assert_eq!(&seed(&[0xab;32]),b"abababababababababababababababab");
    }
}
