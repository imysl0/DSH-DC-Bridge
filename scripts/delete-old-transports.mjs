/**
 * One-off maintenance: remove the two legacy chatmail relay transports so a
 * manual account is the only address the bot answers on. The last transport
 * is never removed; the script prints the transports before and after.
 *
 * Usage: node scripts/delete-old-transports.mjs [addr]...
 * With no addresses it removes every transport except the manual account's.
 */
import { startServer } from '../src/core.js'

const accountsDir = process.env.DC_ACCOUNTS_PATH ?? 'C:/Users/linlin/.dsh/deltachat/accounts'
const keep = process.env.KEEP_ADDR ?? 'bjb_sl@yyyfam.cn'
const wanted = process.argv.slice(2)

const { dc, exited, close } = await startServer({ dir: accountsDir, log: (line) => console.error(`[rpc] ${line}`) })
exited.then((error) => {
  console.error(`rpc-server exited early: ${error.message}`)
  process.exit(1)
})

try {
  const ids = await dc.rpc.getAllAccountIds()
  const accountId = ids[0]
  if (accountId === undefined) throw new Error('no account in the accounts directory')
  const before = await dc.rpc.listTransports(accountId)
  console.log('before:', JSON.stringify(before.map((t) => t.addr), null, 2))
  const targets = wanted.length > 0 ? wanted : before.map((t) => t.addr).filter((addr) => addr !== keep)
  if (targets.length === before.length) throw new Error('refusing to remove every transport')
  for (const addr of targets) {
    try {
      await dc.rpc.deleteTransport(accountId, addr)
      console.log(`removed: ${addr}`)
    } catch (error) {
      console.log(`skipped ${addr}: ${error?.message ?? error}`)
    }
  }
  const after = await dc.rpc.listTransports(accountId)
  console.log('after:', JSON.stringify(after.map((t) => t.addr), null, 2))
  const connectivity = await dc.rpc.getConnectivity(accountId)
  console.log('connectivity:', connectivity)
} finally {
  await close()
}
