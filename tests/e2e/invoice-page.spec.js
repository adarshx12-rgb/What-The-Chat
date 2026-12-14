const { test, expect, openStudio, admin } = require('./fixtures');

async function signIn(page){
  await openStudio(page);
  const email = `inv-page-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`;
  const { data, error } = await admin.auth.admin.createUser({ email, password: 'pw-123456!', email_confirm: true });
  if (error) throw error;
  await page.evaluate(async ([e]) => {
    const sb = WTCCredits.client();
    await sb.auth.signOut();
    await sb.auth.signInWithPassword({ email: e, password: 'pw-123456!' });
  }, [email]);
  return data.user.id;
}

async function issue(userId, over = {}){
  const id = 'pay_page_' + Date.now() + Math.random().toString(36).slice(2, 6);
  const { data, error } = await admin.rpc('issue_invoice', { p: {
    payment_id: id, order_id: null, subscription_id: 'sub_x', user_id: userId, buyer_email: 'buyer@example.com',
    item: 'pro_month', description: 'Texting Studio Pro, monthly', currency: 'INR', international: false, treatment: 'domestic',
    place_of_supply: '35', taxable_minor: 49915, cgst_minor: 4493, utgst_minor: 4492, igst_minor: 0, total_minor: 58900, inr_value_minor: 58900,
    ...over,
  } });
  if (error) throw error;
  return data.invoice_no;
}

const url = (no) => '/invoice.html?no=' + encodeURIComponent(no);

test('the buyer sees a GST tax invoice with the CGST and UTGST split', async ({ page }) => {
  const userId = await signIn(page);
  const no = await issue(userId);
  await page.goto(url(no));
  const doc = page.locator('#invoice');
  await expect(doc).toContainText('Tax invoice');
  await expect(doc).toContainText(no);
  await expect(doc).toContainText('35AAAAA0000A1Z5');
  await expect(doc).toContainText('Test address, Test City');
  await expect(page.locator('#placeOfSupply')).toHaveText('India');
  await expect(doc).toContainText('998439');
  await expect(doc).toContainText('CGST 9%');
  await expect(doc).toContainText('UTGST 9%');
  await expect(doc).not.toContainText('IGST');
  await expect(doc).toContainText('₹499.15');
  await expect(doc).toContainText('₹589.00');
  await expect(doc).toContainText('Rupees Five Hundred Eighty Nine Only');
  await expect(page).toHaveTitle(new RegExp(no.replace(/\//g, '\\/')));
});

test('an IGST invoice for another state', async ({ page }) => {
  const userId = await signIn(page);
  const no = await issue(userId, { buyer_country: 'IN', place_of_supply: '27', cgst_minor: 0, utgst_minor: 0, igst_minor: 8985 });
  await page.goto(url(no));
  await expect(page.locator('#invoice')).toContainText('IGST 18%');
  await expect(page.locator('#invoice')).toContainText('Maharashtra (27)');
  await expect(page.locator('#buyerLocation')).toHaveText('Maharashtra, India');
  await expect(page.locator('#invoice')).not.toContainText('CGST');
});

test('an export invoice carries the LUT line and no tax rows', async ({ page }) => {
  const userId = await signIn(page);
  const no = await issue(userId, { currency: 'USD', international: true, treatment: 'export', place_of_supply: '96', buyer_country: 'US',
    taxable_minor: 800, cgst_minor: 0, utgst_minor: 0, igst_minor: 0, total_minor: 800, inr_value_minor: 70400 });
  await page.goto(url(no));
  const doc = page.locator('#invoice');
  await expect(doc).toContainText('Supply meant for export under LUT without payment of integrated tax (LUT ARN AD350000000000X)');
  await expect(doc).toContainText('Outside India');
  await expect(page.locator('#buyerLocation')).toHaveText('United States');
  await expect(doc).toContainText('$8.00');
  await expect(doc).toContainText('US Dollars Eight Only');
  await expect(doc).not.toContainText('GST 9%');
  await expect(doc).not.toContainText('IGST');
});

test('a credit note names the invoice it reverses', async ({ page }) => {
  const userId = await signIn(page);
  const no = await issue(userId);
  const { data: cn, error } = await admin.rpc('issue_credit_note', { p_invoice_no: no, p_reason: 'Charged twice' });
  if (error) throw error;
  await page.goto(url(cn.invoice_no));
  const doc = page.locator('#invoice');
  await expect(doc).toContainText('Credit note');
  await expect(doc).toContainText('Against invoice ' + no);
  await expect(doc).toContainText('Charged twice');
  await expect(doc).toContainText('-₹589.00');
});

test('another buyer sees "Invoice not found"', async ({ page }) => {
  const owner = await signIn(page);
  const no = await issue(owner);
  await signIn(page);
  await page.goto(url(no));
  await expect(page.locator('#invoiceStatus')).toHaveText('Invoice not found.');
  await expect(page.locator('#invoice')).toBeHidden();
});

test('signed out, the page asks to sign in', async ({ page }) => {
  await page.goto(url('TS/2627/000001'));
  await expect(page.locator('#invoiceStatus')).toContainText('Sign in to see this invoice');
  await expect(page.locator('#invoiceStatus a')).toHaveAttribute('href', 'app/index.html?signin=1');
});

test('printing hides the buttons', async ({ page }) => {
  const userId = await signIn(page);
  const no = await issue(userId);
  await page.goto(url(no));
  await expect(page.locator('#printBtn')).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#printBtn')).toBeHidden();
  await expect(page.locator('#invoice')).toBeVisible();
});
