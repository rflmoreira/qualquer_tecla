import { handleAdvertisingProposal } from './_lib/advertising-proposal-api.mjs';

export default async (req) => handleAdvertisingProposal(req);

export const config = {
    path: '/api/advertising-proposal'
};
