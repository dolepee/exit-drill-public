// The deployment declares this route explicitly. New mints need independent verification.
import * as sdk from '@raydium-io/raydium-sdk-v2';
import { PublicKey } from '@solana/web3.js';
import BN from 'bn.js';
import { loadClmmInterval } from './clmm-interval.mjs';

export const nosInterval = Object.freeze({
  mint: 'nosXBVoaCTtYdLvKY6Csb4AC8JCdQKKAaWYtx2ZMoo7',
  poolId: '3GkFzURGWNWyErnjQvnkZpgcLnNocjnRwvMYXiVDiVQk',
  quoteMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  load: args => loadClmmInterval({ ...args, sdk, PublicKey, BN }),
});
