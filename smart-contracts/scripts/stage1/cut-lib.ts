// Stage 1 (RFP v2) diamond cut builder. Read-only helper: reads artifacts + loupe, sends nothing.
// Draft authored for the EOC runbook; mirrors test/helpers/deployers/diamond/facets/diamond-upgrade.ts:75-113
import { Fragment, Interface, Provider, ZeroAddress, getAddress, isAddress } from 'ethers';
import hre from 'hardhat';

export const ACTION = { Add: 0, Replace: 1, Remove: 2 } as const;
export const DIAMOND_CUT_SIG = 'diamondCut((address,uint8,bytes4[])[],address,bytes)';

export async function iface(name: string): Promise<Interface> {
  const a = await hre.artifacts.readArtifact(name);
  return new Interface(a.abi);
}
const sel = (i: Interface) =>
  i.fragments.filter(Fragment.isFunction).map((f) => ({ selector: f.selector, sig: f.format('sighash') }));

export async function selectorSets() {
  const [router, stats, payouts, ds, dsf, legacyRouter, legacyIface] = await Promise.all([
    iface('ISessionRouter'),
    iface('IStatsStorage'),
    iface('IProviderPayouts'),
    iface('IDelegateStaking'),
    iface('IDelegateStakingFunding'),
    iface('ISessionRouterLegacy'),
    iface('ISessionRouterLegacy'),
  ]);
  const legacy = sel(legacyRouter).map((s) => s.selector);
  const routerSel = [...sel(router), ...sel(stats)];
  const payoutSel = sel(payouts);
  return {
    legacy,
    routerSel,
    movedSel: payoutSel.filter((s) => legacy.includes(s.selector)),
    newPayoutSel: payoutSel.filter((s) => !legacy.includes(s.selector)),
    dsSel: sel(ds),
    dsfSel: sel(dsf),
    payoutsIface: await iface('ProviderPayouts'),
  };
}

export type Facets = {
  sessionRouter: string;
  providerPayouts: string;
  delegateStaking: string;
  delegateStakingFunding: string;
};

export async function buildCut(f: Facets) {
  const s = await selectorSets();
  const cuts = [
    { label: 'Replace SessionRouter', facetAddress: f.sessionRouter, action: ACTION.Replace, items: s.routerSel },
    {
      label: 'Replace ProviderPayouts (moved views)',
      facetAddress: f.providerPayouts,
      action: ACTION.Replace,
      items: s.movedSel,
    },
    { label: 'Add ProviderPayouts', facetAddress: f.providerPayouts, action: ACTION.Add, items: s.newPayoutSel },
    { label: 'Add DelegateStaking', facetAddress: f.delegateStaking, action: ACTION.Add, items: s.dsSel },
    {
      label: 'Add DelegateStakingFunding',
      facetAddress: f.delegateStakingFunding,
      action: ACTION.Add,
      items: s.dsfSel,
    },
  ];
  const all = cuts.flatMap((c) => c.items.map((i) => i.selector));
  if (new Set(all).size !== all.length) throw new Error('duplicate selector across groups');
  if (all.length !== 66) throw new Error(`expected 66 selectors, got ${all.length}`);
  const initData = s.payoutsIface.encodeFunctionData('__ProviderPayouts_init');
  const tuple = cuts.map((c) => [c.facetAddress, c.action, c.items.map((i) => i.selector)]);
  const diamondIface = new Interface([`function ${DIAMOND_CUT_SIG}`]);
  const calldata = diamondIface.encodeFunctionData(DIAMOND_CUT_SIG, [tuple, f.providerPayouts, initData]);
  return { cuts, initFacet: f.providerPayouts, initData, calldata, tuple };
}

export function reqAddr(name: string, v?: string): string {
  if (!v || !isAddress(v) || v === ZeroAddress) throw new Error(`${name} must be a non-zero address (got ${v})`);
  return getAddress(v);
}

const LOUPE = new Interface([
  'function owner() view returns (address)',
  'function facets() view returns ((address facetAddress, bytes4[] functionSelectors)[])',
  'function facetAddress(bytes4) view returns (address)',
  'function facetAddresses() view returns (address[])',
]);

// Preflight: every Replace selector must already be on ONE legacy facet; every Add selector absent.
export async function preflight(
  provider: Provider,
  diamond: string,
  cuts: Awaited<ReturnType<typeof buildCut>>['cuts'],
) {
  const owner: string = LOUPE.decodeFunctionResult(
    'owner',
    await provider.call({ to: diamond, data: LOUPE.encodeFunctionData('owner') }),
  )[0];
  const ownerCode = await provider.getCode(owner);
  const facets = LOUPE.decodeFunctionResult(
    'facets',
    await provider.call({ to: diamond, data: LOUPE.encodeFunctionData('facets') }),
  )[0];
  const map = new Map<string, string>();
  for (const fc of facets) for (const x of fc.functionSelectors) map.set(x, fc.facetAddress);
  const problems: string[] = [];
  let legacyFacet: string | undefined;
  for (const c of cuts)
    for (const it of c.items) {
      const cur = map.get(it.selector);
      if (c.action === ACTION.Replace) {
        if (!cur) problems.push(`REPLACE selector ${it.selector} ${it.sig} not found on live diamond`);
        else if (cur.toLowerCase() === c.facetAddress.toLowerCase())
          problems.push(`REPLACE ${it.sig} already points at the new facet`);
        else {
          legacyFacet ??= cur;
          if (cur !== legacyFacet)
            problems.push(`REPLACE ${it.sig} lives on ${cur}, not on the common legacy facet ${legacyFacet}`);
        }
      } else if (cur) problems.push(`ADD selector ${it.selector} ${it.sig} already served by ${cur}`);
    }
  const legacySelectors = facets.find((fc: any) => fc.facetAddress === legacyFacet)?.functionSelectors ?? [];
  const covered = new Set(
    cuts.filter((c) => c.action === ACTION.Replace).flatMap((c) => c.items.map((i) => i.selector)),
  );
  const leftover = [...legacySelectors].filter((x: string) => !covered.has(x));
  if (leftover.length)
    problems.push(
      `legacy facet ${legacyFacet} serves ${leftover.length} selector(s) NOT in this cut: ${leftover.join(',')}`,
    );
  return {
    owner,
    ownerIsEOA: ownerCode === '0x',
    facets,
    legacyFacet,
    legacySelectorCount: legacySelectors.length,
    problems,
  };
}

export async function runPostcheck(provider: Provider, D: string, f: Facets, log = console.log) {
  const cut = await buildCut(f);
  const facets = LOUPE.decodeFunctionResult(
    'facets',
    await provider.call({ to: D, data: LOUPE.encodeFunctionData('facets') }),
  )[0];
  const m = new Map<string, string>();
  for (const x of facets) for (const s of x.functionSelectors) m.set(s, x.facetAddress);
  let total = 0,
    bad = 0;
  for (const c of cut.cuts)
    for (const it of c.items) {
      total++;
      if (m.get(it.selector)?.toLowerCase() !== c.facetAddress.toLowerCase()) {
        bad++;
        log(`NOT ROUTED ${it.sig} live=${m.get(it.selector)}`);
      }
    }
  log(`routing: ${total - bad}/${total} selectors -> intended facets`);
  log(`facets() lists ${facets.length} facets:`);
  for (const x of facets) log(`   ${x.facetAddress} ${x.functionSelectors.length} selectors`);
  const P = await iface('ProviderPayouts');
  try {
    await provider.call({ to: D, data: P.encodeFunctionData('__ProviderPayouts_init') });
    log('FAIL: __ProviderPayouts_init did not revert');
    bad++;
  } catch {
    log('ok: __ProviderPayouts_init replay reverts');
  }
  const call = async (fn: string, args: any[] = []) => {
    try {
      return P.decodeFunctionResult(
        fn,
        await provider.call({ to: D, data: P.encodeFunctionData(fn, args) }),
      ).toString();
    } catch (e: any) {
      bad++;
      return 'REVERT ' + (e.shortMessage ?? e.message);
    }
  };
  log(
    'getProviderLifetimeClaimed(0x..01) = ' +
      (await call('getProviderLifetimeClaimed', ['0x0000000000000000000000000000000000000001'])) +
      '  (2nd value = cut block timestamp)',
  );
  log('getPendingProviderClaims = ' + (await call('getPendingProviderClaims')));
  log('getTodaysBudget(now) = ' + (await call('getTodaysBudget', [Math.floor(Date.now() / 1000)])));
  log(bad ? `POSTCHECK FAILED (${bad})` : 'POSTCHECK OK');
  return bad === 0;
}
