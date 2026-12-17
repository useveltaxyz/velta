import { paymentsDisabled } from '@/lib/core';
// Top-up intake is fail-closed: no deposit address, no card checkout, no
// money accepted, regardless of environment or request body. See
// paymentsDisabled in lib/core.js for what enabling it would require.
export async function POST() { return paymentsDisabled(); }
export async function GET() { return paymentsDisabled(); }
