// Read-only: compares on-chain runtime bytecode of each deployed facet to the local artifact (library links substituted).
// Usage: FACETS=stage1-facets.json npx hardhat --config hardhat.stage1.config.ts run scripts/stage1/verify-bytecode.ts --network base_sepolia
import { readFileSync } from 'fs';
import hre from 'hardhat';

function stripMeta(h: string) {
  // drop solc CBOR metadata tail
  const len = parseInt(h.slice(-4), 16) * 2 + 4;
  return h.slice(0, h.length - len);
}
async function main() {
  const f = JSON.parse(readFileSync(process.env.FACETS ?? 'stage1-facets.json', 'utf8'));
  const names: Record<string, string> = {
    sessionRouter: 'SessionRouter',
    providerPayouts: 'ProviderPayouts',
    delegateStaking: 'DelegateStaking',
    delegateStakingFunding: 'DelegateStakingFunding',
    LinearDistributionIntervalDecrease: 'LinearDistributionIntervalDecrease',
  };
  let bad = 0;
  for (const [k, name] of Object.entries(names)) {
    const art = await hre.artifacts.readArtifact(name);
    let code = art.deployedBytecode.slice(2);
    for (const [file, libs] of Object.entries(art.deployedLinkReferences ?? {}))
      for (const [lib, refs] of Object.entries(libs as any))
        for (const r of refs as any[]) {
          const addr = f.LinearDistributionIntervalDecrease.slice(2).toLowerCase();
          code = code.slice(0, r.start * 2) + addr + code.slice(r.start * 2 + r.length * 2);
        }
    const live = (await hre.ethers.provider.getCode(f[k])).slice(2);
    // LDID is a library: its runtime embeds its own address in the first PUSH20; compare after metadata strip and mask that address
    let a = stripMeta(code),
      b = stripMeta(live);
    if (name === 'LinearDistributionIntervalDecrease') {
      const self = f[k].slice(2).toLowerCase();
      a = a.replace(/^73[0-9a-f]{40}/, '73' + self);
    }
    const ok = a === b;
    console.log(ok ? 'MATCH   ' : 'MISMATCH', name.padEnd(36), f[k]);
    if (!ok) bad++;
  }
  if (bad) process.exitCode = 3;
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
