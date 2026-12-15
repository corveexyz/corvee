// JSON-RPC endpoints. `live` = Robinhood Chain mainnet, READ-ONLY (send and sign methods are refused here and in the
// proxy). `fork` = the local anvil fork, the only place anything is ever sent. Client shared with the CLI.
import { CONFIG } from "./env.mjs";
import { createRpc } from "../cli/lib/rpc.mjs";

export { RpcError, toHex, padAddr, TRANSFER_TOPIC } from "../cli/lib/rpc.mjs";
export const live = createRpc(CONFIG.liveRpc, { readOnly: true });
export const fork = createRpc(CONFIG.forkRpc, { timeoutMs: 120_000, retries: 1 });
