// Deploys the 4 Stage 1 facets + LinearDistributionIntervalDecrease library. Permissionless (any funded EOA).
// Touches NO diamond state. Usage:
//   PRIVATE_KEY=<deployer key from YOUR shell> npx hardhat --config hardhat.stage1.config.ts run scripts/stage1/deploy-facets.ts --network base_sepolia
import { writeFileSync } from 'fs';
import hre from 'hardhat';

async function main() {
  const { ethers } = hre;
  const net = await ethers.provider.getNetwork();
  if (net.chainId !== 84532n) throw new Error(`chainId ${net.chainId} != 84532`);
  const [signer] = await ethers.getSigners();
  if (!signer) throw new Error('no signer: set PRIVATE_KEY in your shell');
  console.log(
    'deployer',
    signer.address,
    'balance',
    ethers.formatEther(await ethers.provider.getBalance(signer.address)),
    'ETH',
  );
  const dep = async (name: string, libs?: Record<string, string>) => {
    const f = await ethers.getContractFactory(name, libs ? { libraries: libs } : {});
    const c = await f.deploy();
    await c.waitForDeployment();
    const a = await c.getAddress();
    const code = await ethers.provider.getCode(a);
    console.log(name.padEnd(28), a, 'runtime bytes', (code.length - 2) / 2);
    return a;
  };
  const ldid = await dep('LinearDistributionIntervalDecrease');
  const libs = { LinearDistributionIntervalDecrease: ldid };
  const out = {
    chainId: Number(net.chainId),
    deployer: signer.address,
    LinearDistributionIntervalDecrease: ldid,
    sessionRouter: await dep('SessionRouter', libs),
    providerPayouts: await dep('ProviderPayouts', libs),
    delegateStaking: await dep('DelegateStaking', libs),
    delegateStakingFunding: await dep('DelegateStakingFunding'),
  };
  writeFileSync(process.env.OUT ?? 'stage1-facets.json', JSON.stringify(out, null, 2));
  console.log('wrote', process.env.OUT ?? 'stage1-facets.json');
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
