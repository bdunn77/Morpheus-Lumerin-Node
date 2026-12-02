// Read-only post-cut verification (also a negative control before the cut).
//   RPC_URL=https://sepolia.base.org FACETS=stage1-facets.json npx hardhat --config hardhat.stage1.config.ts run scripts/stage1/postcheck.ts
import { JsonRpcProvider } from 'ethers';
import { readFileSync } from 'fs';

import { runPostcheck } from './cut-lib';

async function main() {
  const provider = new JsonRpcProvider(process.env.RPC_URL ?? 'https://sepolia.base.org');
  const D = process.env.DIAMOND ?? '0xA328196f2438DADA5ab729E39388D86896c27c85';
  const f = JSON.parse(readFileSync(process.env.FACETS ?? 'stage1-facets.json', 'utf8'));
  const ok = await runPostcheck(provider, D, f);
  if (!ok) process.exitCode = 5;
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
