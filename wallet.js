export function reserve(wallet,amount){if(!Number.isInteger(amount)||amount<10||amount>wallet.balance||wallet.held)return false;wallet.balance-=amount;wallet.held=amount;return true;}
export function settle(wallet,result){const held=wallet.held;if(!held)return 0;const payout=result==='player'?held*2:result==='draw'?held:0;wallet.balance+=payout;wallet.held=0;return payout;}
export function cancel(wallet){wallet.balance+=wallet.held;wallet.held=0;}
