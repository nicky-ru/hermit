import {
  type Address,
  encodeAbiParameters,
  getAddress,
  type Hex,
  keccak256,
  zeroAddress,
  zeroHash,
} from 'viem';
import { z } from 'zod';
import rawDeployments from './deployments.json' with { type: 'json' };

const evmAddressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'Expected 20-byte EVM address')
  .transform((value) => getAddress(value) as Address)
  .refine((value) => value !== zeroAddress, 'Zero address is not allowed');

const bytes32HexSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, 'Expected 32-byte hex string')
  .transform((value) => value.toLowerCase() as Hex)
  .refine((value) => value !== zeroHash, 'Zero hash is not allowed');

const activeProfileSchema = z.object({
  status: z.literal('active'),
  release: z.string().min(1),
  deploymentId: bytes32HexSchema,
  poolId: bytes32HexSchema,
  operator: evmAddressSchema,
  baseSepolia: z.object({
    chainId: z.literal(84532),
    usdc: evmAddressSchema,
    callbackProxy: evmAddressSchema,
    pooledRouter: evmAddressSchema,
    poolVault: evmAddressSchema,
  }),
  unichainSepolia: z.object({
    chainId: z.literal(1301),
    usdc: evmAddressSchema,
    callbackProxy: evmAddressSchema,
    pooledRouter: evmAddressSchema,
    poolVault: evmAddressSchema,
  }),
  reactiveLasna: z.object({
    chainId: z.literal(5318007),
    system: evmAddressSchema,
    treasuryMandates: evmAddressSchema,
    sweepAutomator: evmAddressSchema,
    coordinator: evmAddressSchema,
  }),
});

const placeholderProfileSchema = z.object({
  status: z.literal('placeholder'),
  release: z.string().min(1),
});

const manifestSchema = z.object({
  defaultProfile: z.string().min(1),
  profiles: z.record(
    z.string().min(1),
    z.discriminatedUnion('status', [
      activeProfileSchema,
      placeholderProfileSchema,
    ]),
  ),
});

export type TidepoolProfile = z.infer<typeof activeProfileSchema>;
export type TidepoolManifest = z.infer<typeof manifestSchema>;

export const pooledRouterAbi = [
  {
    type: 'function',
    name: 'createMerchantVault',
    stateMutability: 'nonpayable',
    inputs: [],
    outputs: [{ name: 'vault', type: 'address', internalType: 'address' }],
  },
] as const;

export const treasuryMandatesAbi = [
  {
    type: 'function',
    name: 'setPolicy',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'merchant', type: 'bytes32', internalType: 'bytes32' },
      { name: 'expectedRevision', type: 'uint256', internalType: 'uint256' },
      {
        name: 'update',
        type: 'tuple[]',
        internalType: 'struct TreasuryMandates.SourceRule[]',
        components: [
          { name: 'poolId', type: 'bytes32', internalType: 'bytes32' },
          { name: 'sourceChainId', type: 'uint256', internalType: 'uint256' },
          { name: 'sourceVault', type: 'address', internalType: 'address' },
          {
            name: 'destinationChainId',
            type: 'uint256',
            internalType: 'uint256',
          },
          {
            name: 'destinationRecipient',
            type: 'address',
            internalType: 'address',
          },
          {
            name: 'operatorRecipient',
            type: 'address',
            internalType: 'address',
          },
          {
            name: 'accumulationThreshold',
            type: 'uint256',
            internalType: 'uint256',
          },
          { name: 'operatingFloor', type: 'uint256', internalType: 'uint256' },
          { name: 'grossLot', type: 'uint256', internalType: 'uint256' },
          { name: 'minimumNet', type: 'uint256', internalType: 'uint256' },
          { name: 'maximumFee', type: 'uint256', internalType: 'uint256' },
          { name: 'expiresAt', type: 'uint256', internalType: 'uint256' },
        ],
      },
    ],
    outputs: [],
  },
] as const;

export const TIDEPOOL_ABI = [
  ...pooledRouterAbi,
  ...treasuryMandatesAbi,
] as const;

/**
 * Loads and validates a Tidepool deployment profile, failing closed if missing or unpopulated.
 */
export function loadTidepoolConfig(
  profileName?: string,
  manifestInput: unknown = rawDeployments,
): TidepoolProfile {
  const manifest = manifestSchema.parse(manifestInput);
  const selectedName = profileName ?? manifest.defaultProfile;
  const entry = manifest.profiles[selectedName];

  if (!entry) {
    throw new Error(`Unknown Tidepool profile: ${selectedName}`);
  }
  if (entry.status !== 'active') {
    throw new Error(
      `Tidepool profile "${selectedName}" is a placeholder and cannot be used`,
    );
  }

  return entry;
}

/**
 * Derives the deterministic Tidepool merchantId for an owner address under a deployment.
 */
export function deriveTidepoolMerchantId(
  deploymentId: Hex,
  owner: Address,
): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'address' }],
      [deploymentId, getAddress(owner)],
    ),
  );
}
