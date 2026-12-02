// Read-only. Usage:
//  FACETS=stage1-facets.json npx hardhat --config hardhat.stage1.config.ts run scripts/stage1/print-cut.ts
//  (or set SESSION_ROUTER, PROVIDER_PAYOUTS, DELEGATE_STAKING, DELEGATE_STAKING_FUNDING instead of FACETS)
//  Optional: RPC_URL (default https://sepolia.base.org), DIAMOND (default Base Sepolia diamond), OUT (default stage1-cut.json)
import { JsonRpcProvider } from 'ethers';
import { existsSync, readFileSync, writeFileSync } from 'fs';

import { buildCut, preflight, reqAddr } from './cut-lib';

async function main() {
  const provider = new JsonRpcProvider(process.env.RPC_URL ?? 'https://sepolia.base.org');
  const net = await provider.getNetwork();
  const diamond = reqAddr('DIAMOND', process.env.DIAMOND ?? '0xA328196f2438DADA5ab729E39388D86896c27c85');
  if (net.chainId !== 84532n && process.env.ALLOW_OTHER_CHAIN !== '1')
    throw new Error(`chainId ${net.chainId} is not 84532 (Base Sepolia)`);
  const file =
    process.env.FACETS && existsSync(process.env.FACETS)
      ? JSON.parse(readFileSync(process.env.FACETS, 'utf8'))
      : undefined;
  const facets = {
    sessionRouter: reqAddr('SESSION_ROUTER', file?.sessionRouter ?? process.env.SESSION_ROUTER),
    providerPayouts: reqAddr('PROVIDER_PAYOUTS', file?.providerPayouts ?? process.env.PROVIDER_PAYOUTS),
    delegateStaking: reqAddr('DELEGATE_STAKING', file?.delegateStaking ?? process.env.DELEGATE_STAKING),
    delegateStakingFunding: reqAddr(
      'DELEGATE_STAKING_FUNDING',
      file?.delegateStakingFunding ?? process.env.DELEGATE_STAKING_FUNDING,
    ),
  };
  for (const [k, v] of Object.entries(facets))
    if ((await provider.getCode(v)) === '0x') throw new Error(`${k} ${v} has no code on chain ${net.chainId}`);
  const cut = await buildCut(facets);
  const pf = await preflight(provider, diamond, cut.cuts);
  const block = await provider.getBlockNumber();
  console.log(`chainId=${net.chainId} block=${block} diamond=${diamond}`);
  console.log(
    `owner=${pf.owner} (${pf.ownerIsEOA ? 'EOA' : 'CONTRACT/Safe'})  legacyFacet=${pf.legacyFacet} (${pf.legacySelectorCount} selectors)`,
  );
  for (const c of cut.cuts)
    console.log(
      `  ${['Add', 'Replace', 'Remove'][c.action]} @ ${c.facetAddress}  ${c.items.length} selectors  [${c.label}]`,
    );
  console.log(`init=${cut.initFacet} initData=${cut.initData}`);
  if (pf.problems.length) {
    console.log('PREFLIGHT FAILED:');
    pf.problems.forEach((p) => console.log('  - ' + p));
    process.exitCode = 2;
    return;
  }
  console.log('PREFLIGHT OK');
  const out = {
    chainId: Number(net.chainId),
    diamond,
    owner: pf.owner,
    preflightBlock: block,
    facets,
    legacyFacet: pf.legacyFacet,
    cut: cut.cuts.map((c) => ({
      label: c.label,
      facetAddress: c.facetAddress,
      action: c.action,
      selectors: c.items.map((i) => ({ selector: i.selector, sig: i.sig })),
    })),
    initFacet: cut.initFacet,
    initData: cut.initData,
    tx: { to: diamond, value: '0', data: cut.calldata },
  };
  writeFileSync(process.env.OUT ?? 'stage1-cut.json', JSON.stringify(out, null, 2));
  console.log(`wrote ${process.env.OUT ?? 'stage1-cut.json'}  calldata bytes=${(cut.calldata.length - 2) / 2}`);
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
