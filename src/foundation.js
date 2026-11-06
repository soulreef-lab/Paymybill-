'use strict';

/**
 * Details of the charity that receives donations and of the company that runs
 * the platform. Set the real values through environment variables before going
 * live: while FOUNDATION_TAX_CODE is empty, receipts are marked as a sample
 * ("fac-simile") and are not valid for tax purposes.
 */
function foundationInfo(env = process.env) {
  const taxCode = env.FOUNDATION_TAX_CODE || '';
  return {
    name: env.FOUNDATION_NAME || 'Fondazione PayMyBill ETS',
    tax_code: taxCode || '00000000000',
    runts: env.FOUNDATION_RUNTS || 'in attesa di iscrizione',
    address: env.FOUNDATION_ADDRESS || 'Via dell\'Esempio 1, 20100 Milano (MI)',
    iban: env.FOUNDATION_IBAN || 'IT60 X054 2811 1010 0000 0123 456',
    email: env.FOUNDATION_EMAIL || 'donazioni@paymybill.example',
    platform_company: env.PLATFORM_COMPANY || 'PayMyBill S.r.l. Società Benefit',
    sample: !taxCode,
  };
}

module.exports = { foundationInfo };
