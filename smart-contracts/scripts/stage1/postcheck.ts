import { JsonRpcProvider } from 'ethers';

import { assertChain, diamondAddress, loadFacets, runPostcheck } from './cut-lib';

async function main(): Promise<void> {
  // Use the configured RPC URL or fall back to the default public Sepolia endpoint
  const rpcUrl = process.env.RPC_URL ?? 'https://sepolia.base.org';
  const provider = new JsonRpcProvider(rpcUrl);

  // Path to the facets file; default matches the build output location
  const facetsPath = process.env.FACETS ?? 'stage1-facets.json';
  // loadFacets validates the file's structure, address checksums, and chain ID
  const facets = loadFacets(facetsPath);

  // Confirm the provider points to Base Sepolia before any further checks
  await assertChain(provider);

  // Diamond address is loaded from the local deployment config, not overridable
  const diamond = diamondAddress();

  // Execute the post-check logic to verify on-chain state matches expectations
  const ok = await runPostcheck(provider, diamond, facets);

  if (!ok) {
    // Post-check indicates a mismatch; exit code 5 signals scripted failure
    process.exitCode = 5;
  }
}

main().catch((e: unknown) => {
  // Catch block for any exceptions thrown during the check
  console.error(e);
  process.exitCode = 1;
});
