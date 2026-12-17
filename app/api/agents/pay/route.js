import { paymentsDisabled } from '@/lib/core';
// Hard-disabled in the free tier, regardless of environment variables.
export async function POST() { return paymentsDisabled(); }
export async function GET() { return paymentsDisabled(); }
