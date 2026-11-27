use anchor_lang::prelude::*;
use anchor_lang::Discriminator;
use ephemeral_rollups_sdk::{
    anchor::vrf,
    vrf::{
        consts::{program_identity_pubkey, scoped_vrf_identity_const, DEFAULT_QUEUE, VRF_PROGRAM_ID},
        instructions::{create_request_randomness_ix_const, RequestRandomnessParams},
        types::SerializableAccountMeta,
    },
};

declare_id!("H5C2ZAAcwFR31wwJA6YvH3WVM1mJpJ38CPmoZfpoAWdd");

const PACK_TREASURY: Pubkey = Pubkey::from_str_const("A2jr38Fs227NDEwhs5hmtMNq8zpTbn69YcqEx5KF6UPm");
const OPENING_SPACE: usize = Opening::DISCRIMINATOR.len() + Opening::INIT_SPACE;
const SALE_SPACE: usize = 8 + 32;

fn pack_price(kind: u8) -> Result<u64> {
    match kind {
        0 => Ok(10_000_000),
        1 => Ok(25_000_000),
        _ => err!(OverdrawError::UnknownKind),
    }
}

const PROGRAM_IDENTITY: Pubkey = program_identity_pubkey(&crate::ID);
// Derive the oracle signer at build time so verification fits the callback's compute budget.
const VRF_CALLBACK_IDENTITY: Pubkey = Pubkey::new_from_array(scoped_vrf_identity_const(&crate::ID).0);

#[program]
pub mod overdraw_vrf {
    use super::*;

    pub fn request_randomness(
        ctx: Context<RequestRandomness>,
        nonce: [u8; 32],
        kind: u8,
        commitment: [u8; 32],
    ) -> Result<()> {
        require!(kind == 2, OverdrawError::PackPurchaseRequired);
        start_opening(ctx, nonce, kind, commitment)
    }

    pub fn buy_pack<'info>(
        ctx: Context<'info, RequestRandomness<'info>>,
        nonce: [u8; 32],
        kind: u8,
        price_lamports: u64,
    ) -> Result<()> {
        let price = pack_price(kind)?;
        require_eq!(price_lamports, price, OverdrawError::IncorrectPrice);
        let treasury = ctx.remaining_accounts.first().ok_or(OverdrawError::IncorrectTreasury)?;
        require_keys_eq!(treasury.key(), PACK_TREASURY, OverdrawError::IncorrectTreasury);
        require!(treasury.is_writable && ctx.accounts.payer.key() != treasury.key(), OverdrawError::IncorrectTreasury);
        let transfer = anchor_lang::system_program::Transfer {
            from: ctx.accounts.payer.to_account_info(),
            to: treasury.clone(),
        };
        anchor_lang::system_program::transfer(CpiContext::new(ctx.accounts.system_program.key(), transfer), price)?;

        // Keep the historical Opening prefix readable by the oracle and legacy clients.
        // Only this instruction can create a pack account with the sale receipt suffix.
        {
            let info = ctx.accounts.opening.to_account_info();
            let mut data = info.try_borrow_mut_data()?;
            data[OPENING_SPACE..OPENING_SPACE + 8].copy_from_slice(&price.to_le_bytes());
            data[OPENING_SPACE + 8..].copy_from_slice(treasury.key.as_ref());
        }
        start_opening(ctx, nonce, kind, [0; 32])
    }

    pub fn fulfill_randomness(
        ctx: Context<FulfillRandomness>,
        randomness: [u8; 32],
        nonce: [u8; 32],
    ) -> Result<()> {
        ctx.accounts.opening.fulfill(nonce, randomness)?;
        msg!("Overdraw fulfilled {}", ctx.accounts.opening.key());
        Ok(())
    }
}

fn start_opening(ctx: Context<RequestRandomness>, nonce: [u8; 32], kind: u8, commitment: [u8; 32]) -> Result<()> {
    let owner = ctx.accounts.payer.key();
    let opening = ctx.accounts.opening.key();
    ctx.accounts.opening.set_inner(Opening::new(owner, nonce, kind, commitment)?);

    let params = RequestRandomnessParams {
        payer: owner,
        oracle_queue: ctx.accounts.oracle_queue.key(),
        callback_program_id: ID,
        callback_discriminator: instruction::FulfillRandomness::DISCRIMINATOR.to_vec(),
        // The address commits the caller seed to this owner and request.
        caller_seed: opening.to_bytes(),
        accounts_metas: Some(vec![SerializableAccountMeta {
            pubkey: opening,
            is_signer: false,
            is_writable: true,
        }]),
        callback_args: Some(nonce.to_vec()),
    };
    let instruction = create_request_randomness_ix_const(params, PROGRAM_IDENTITY);
    ctx.accounts.invoke_signed_vrf(&ctx.accounts.payer.to_account_info(), &instruction)?;
    msg!("Overdraw requested {} kind {}", opening, kind);
    Ok(())
}

// Field order is also the JS client's account-meta order.
#[vrf]
#[derive(Accounts)]
#[instruction(nonce: [u8; 32], kind: u8)]
pub struct RequestRandomness<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        init, payer = payer, space = OPENING_SPACE + if kind < 2 { SALE_SPACE } else { 0 },
        seeds = [b"opening", payer.key().as_ref(), nonce.as_ref()], bump
    )]
    pub opening: Account<'info, Opening>,
    /// CHECK: This is the SDK's canonical base-layer queue. The CPI validates its data.
    #[account(mut, address = DEFAULT_QUEUE)]
    pub oracle_queue: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: This consumer PDA signs only the outgoing randomness CPI.
    #[account(seeds = [b"identity"], bump)]
    pub program_identity: UncheckedAccount<'info>,
    /// CHECK: The VRF program consumes the canonical slot hashes sysvar.
    #[account(address = ephemeral_rollups_sdk::vrf::compat::slot_hashes::ID)]
    pub slot_hashes: UncheckedAccount<'info>,
    /// CHECK: Only the executable MagicBlock VRF program can receive the CPI.
    #[account(executable, address = VRF_PROGRAM_ID)]
    pub vrf_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct FulfillRandomness<'info> {
    #[account(address = VRF_CALLBACK_IDENTITY)]
    pub vrf_program_identity: Signer<'info>,
    #[account(mut, seeds = [b"opening", opening.owner.as_ref(), opening.nonce.as_ref()], bump)]
    pub opening: Account<'info, Opening>,
}

#[account]
#[derive(InitSpace)]
pub struct Opening {
    pub owner: Pubkey,
    pub nonce: [u8; 32],
    pub kind: u8,
    pub commitment: [u8; 32],
    pub fulfilled: bool,
    pub randomness: [u8; 32],
}

impl Opening {
    fn new(owner: Pubkey, nonce: [u8; 32], kind: u8, commitment: [u8; 32]) -> Result<Self> {
        require!(kind <= 2, OverdrawError::UnknownKind);
        require!((kind == 2) == (commitment != [0; 32]), OverdrawError::InvalidCommitment);
        Ok(Self { owner, nonce, kind, commitment, fulfilled: false, randomness: [0; 32] })
    }

    fn fulfill(&mut self, nonce: [u8; 32], randomness: [u8; 32]) -> Result<()> {
        require!(nonce == self.nonce, OverdrawError::WrongNonce);
        require!(!self.fulfilled, OverdrawError::AlreadyFulfilled);
        self.randomness = randomness;
        self.fulfilled = true;
        Ok(())
    }
}

#[error_code]
pub enum OverdrawError {
    #[msg("Unknown Overdraw request kind")]
    UnknownKind,
    #[msg("Pack commitments must be zero; rounds require a nonzero commitment")]
    InvalidCommitment,
    #[msg("Callback nonce does not match the request")]
    WrongNonce,
    #[msg("Opening has already been fulfilled")]
    AlreadyFulfilled,
    #[msg("A collection pack requires a purchase")]
    PackPurchaseRequired,
    #[msg("The signed price does not match the pack price")]
    IncorrectPrice,
    #[msg("Invalid pack treasury")]
    IncorrectTreasury,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn purchase_prices_and_receipt_layout() {
        assert_eq!(pack_price(0).unwrap(), 10_000_000);
        assert_eq!(pack_price(1).unwrap(), 25_000_000);
        assert!(pack_price(2).is_err());
        assert_eq!((OPENING_SPACE, SALE_SPACE), (138, 40));
    }

    #[test]
    fn rejects_invalid_kinds_and_commitments() {
        let owner = Pubkey::new_from_array([7; 32]);
        for kind in [0, 1] {
            assert!(Opening::new(owner, [1; 32], kind, [0; 32]).is_ok());
            assert!(Opening::new(owner, [1; 32], kind, [1; 32]).is_err());
        }
        assert!(Opening::new(owner, [1; 32], 2, [0; 32]).is_err());
        assert!(Opening::new(owner, [1; 32], 3, [1; 32]).is_err());
    }

    #[test]
    fn callback_is_bound_to_one_pending_request_including_zero_output() {
        let owner = Pubkey::new_from_array([7; 32]);
        let mut opening = Opening::new(owner, [1; 32], 2, [2; 32]).unwrap();
        assert!(opening.fulfill([8; 32], [9; 32]).is_err());
        assert!(!opening.fulfilled);
        opening.fulfill([1; 32], [0; 32]).unwrap();
        assert!(opening.fulfilled);
        assert!(opening.fulfill([1; 32], [5; 32]).is_err());
        assert_eq!(opening.randomness, [0; 32]);
        assert_eq!((opening.owner, opening.commitment), (owner, [2; 32]));
    }

    #[test]
    fn callback_context_requires_the_signed_consumer_scoped_oracle_identity() {
        let owner = Pubkey::new_from_array([7; 32]);
        let nonce = [11; 32];
        let opening_key = Pubkey::find_program_address(&[b"opening", owner.as_ref(), &nonce], &ID).0;
        let scoped = Pubkey::find_program_address(&[b"identity", ID.as_ref()], &VRF_PROGRAM_ID).0;
        let validate = |identity: Pubkey, signed: bool| {
            let mut receipt = Vec::new();
            Opening::new(owner, nonce, 0, [0; 32]).unwrap().try_serialize(&mut receipt).unwrap();
            let mut oracle_lamports = 1;
            let mut receipt_lamports = 1;
            let accounts = [
                AccountInfo::new(&identity, signed, false, &mut oracle_lamports, &mut [], &VRF_PROGRAM_ID, false),
                AccountInfo::new(&opening_key, false, true, &mut receipt_lamports, &mut receipt, &ID, false),
            ];
            let valid = FulfillRandomness::try_accounts(
                &ID, &mut &accounts[..], &[], &mut Default::default(), &mut Default::default(),
            ).is_ok();
            valid
        };
        assert!(validate(scoped, true));
        assert!(!validate(scoped, false));
        assert!(!validate(owner, true));
    }

    #[test]
    fn receipt_layout_matches_the_browser_wire_format() {
        let owner = Pubkey::new_from_array([1; 32]);
        let mut opening = Opening::new(owner, [2; 32], 2, [3; 32]).unwrap();
        opening.fulfill([2; 32], [4; 32]).unwrap();
        let mut data = Vec::new();
        opening.try_serialize(&mut data).unwrap();
        assert_eq!(data.len(), 138);
        assert_eq!(&data[..8], Opening::DISCRIMINATOR);
        assert_eq!(&data[8..40], &[1; 32]);
        assert_eq!(&data[40..72], &[2; 32]);
        assert_eq!(data[72], 2);
        assert_eq!(&data[73..105], &[3; 32]);
        assert_eq!(data[105], 1);
        assert_eq!(&data[106..], &[4; 32]);
    }

    #[test]
    fn request_and_callback_keep_the_public_client_abi() {
        use anchor_lang::{InstructionData, ToAccountMetas};
        let key = |value| Pubkey::new_from_array([value; 32]);
        let metas = crate::accounts::RequestRandomness {
            payer: key(1), opening: key(2), oracle_queue: key(3), system_program: key(4),
            program_identity: key(5), slot_hashes: key(6), vrf_program: key(7),
        }.to_account_metas(None);
        assert_eq!(metas.len(), 7);
        for (index, meta) in metas.iter().enumerate() {
            assert_eq!(meta.pubkey, key(index as u8 + 1));
            assert_eq!(meta.is_signer, index == 0);
            assert_eq!(meta.is_writable, index < 3);
        }
        let bytes = instruction::RequestRandomness {
            nonce: [17; 32], kind: 2, commitment: [19; 32],
        }.data();
        assert_eq!(bytes.len(), 73);
        assert_eq!(&bytes[8..40], &[17; 32]);
        assert_eq!(bytes[40], 2);
        assert_eq!(&bytes[41..], &[19; 32]);

        let callback = instruction::FulfillRandomness {
            randomness: [9; 32], nonce: [17; 32],
        }.data();
        assert_eq!(callback.len(), 72);
        assert_eq!(&callback[8..40], &[9; 32]);
        assert_eq!(&callback[40..], &[17; 32]);
    }
}
