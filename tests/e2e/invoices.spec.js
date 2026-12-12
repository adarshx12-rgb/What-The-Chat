const { test, expect, openStudio, admin } = require('./fixtures');

async function signedInStudio(page){
  await openStudio(page);
  const email = `gst-${Date.now()}@example.com`;
  const { data, error } = await admin.auth.admin.createUser({ email, password: 'pw-123456!', email_confirm: true });
  if (error) throw error;
  await page.evaluate(async ([e]) => {
    const sb = WTCCredits.client();
    await sb.auth.signOut();
    await sb.auth.signInWithPassword({ email: e, password: 'pw-123456!' });
    await WTCCredits.refresh();
  }, [email]);
  return data.user.id;
}

async function issue(userId, paymentId){
  const { data, error } = await admin.rpc('issue_invoice', { p: {
    payment_id: paymentId, order_id: 'order_' + paymentId, subscription_id: null, user_id: userId, buyer_email: 'b@example.com',
    item: 'credit_pack', description: '100 credits (one-time)', currency: 'INR', international: false, treatment: 'domestic',
    place_of_supply: '27', taxable_minor: 14915, cgst_minor: 0, utgst_minor: 0, igst_minor: 2685, total_minor: 17600, inr_value_minor: 17600,
  } });
  if (error) throw error;
  return data.invoice_no;
}

test('INR checkout shows GST and waits for the buyer state', async ({ page }) => {
  const userId = await signedInStudio(page);
  await page.click('#creditsChip');
  await page.click('#currencyToggle [data-currency="INR"]');
  await expect(page.locator('#billingStateSelect')).toBeVisible();
  await expect(page.locator('#planPrice')).toContainText('₹499 + GST');
  await expect(page.locator('#planTotal')).toHaveText('₹589 incl. GST');
  await expect(page.locator('#packTotal')).toHaveText('₹176 incl. GST');
  await expect(page.locator('#upgradeBtn')).toBeDisabled();
  await expect(page.locator('#packBtn')).toBeDisabled();

  await page.selectOption('#billingStateSelect', '27');
  await expect(page.locator('#upgradeBtn')).toBeEnabled();
  await expect(page.locator('#packBtn')).toBeEnabled();
  await expect.poll(async () => (await admin.from('profiles').select('billing_state').eq('user_id', userId).single()).data.billing_state).toBe('27');

  await page.click('#intervalToggle [data-interval="year"]');
  await expect(page.locator('#planTotal')).toHaveText('₹4,719 incl. GST');

  await page.click('#currencyToggle [data-currency="USD"]');
  await expect(page.locator('#billingStateSelect')).toBeHidden();
  await expect(page.locator('#planTotal')).toBeHidden();
  await expect(page.locator('#planPrice')).toContainText('$64');
  await expect(page.locator('#upgradeBtn')).toBeEnabled();
});

test('a saved state is picked again next time', async ({ page }) => {
  const userId = await signedInStudio(page);
  await admin.from('profiles').update({ billing_state: '35' }).eq('user_id', userId);
  await page.click('#creditsChip');
  await page.click('#currencyToggle [data-currency="INR"]');
  await expect(page.locator('#billingStateSelect')).toHaveValue('35');
  await expect(page.locator('#upgradeBtn')).toBeEnabled();
});

test('invoices are listed in the account dialog', async ({ page }) => {
  const userId = await signedInStudio(page);
  await page.click('#creditsChip');
  await expect(page.locator('#invoicesSection')).toContainText('No invoices yet.');
  await page.click('#accountCloseBtn');
  const no = await issue(userId, 'pay_list_' + Date.now());
  await page.click('#creditsChip');
  const link = page.locator('#invoicesSection a', { hasText: 'View' });
  await expect(page.locator('#invoicesSection')).toContainText(no);
  await expect(page.locator('#invoicesSection')).toContainText('₹176.00');
  await expect(link).toHaveAttribute('href', '../invoice.html?no=' + encodeURIComponent(no));
});

test('after paying, the status links to the new invoice', async ({ page }) => {
  await page.route('**/functions/v1/billing', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (body.action !== 'pack') return route.continue();
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ order_id: 'order_e2e', amount: 17600, currency: 'INR', key_id: 'rzp_test_e2e' }) });
  });
  await page.route('https://checkout.razorpay.com/v1/checkout.js', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: 'window.Razorpay = function (o) { window.__rzp = o; this.open = function () {}; this.on = function () {}; };',
  }));
  const userId = await signedInStudio(page);
  await admin.from('profiles').update({ billing_state: '27' }).eq('user_id', userId);
  await page.click('#creditsChip');
  await page.click('#currencyToggle [data-currency="INR"]');
  await expect(page.locator('#packBtn')).toBeEnabled();
  await page.click('#packBtn');
  await expect.poll(() => page.evaluate(() => window.__rzp && window.__rzp.order_id)).toBe('order_e2e');
  // Closed while Razorpay is open (it would cover it), back when Razorpay closes.
  await expect(page.locator('#accountDialog')).toBeHidden();
  await page.evaluate(() => window.__rzp.modal.ondismiss());
  await expect(page.locator('#accountDialog')).toBeVisible();
  await page.evaluate(() => { window.__rzp = null; });
  await page.click('#packBtn');
  await expect.poll(() => page.evaluate(() => window.__rzp && window.__rzp.order_id)).toBe('order_e2e');
  await expect(page.locator('#accountDialog')).toBeHidden();

  const payId = 'pay_e2e_' + Date.now();
  const no = await issue(userId, payId);
  const { data: p } = await admin.from('profiles').select('credits').eq('user_id', userId).single();
  await admin.from('profiles').update({ credits: p.credits + 100 }).eq('user_id', userId);
  await page.evaluate((id) => window.__rzp.handler({ razorpay_payment_id: id, razorpay_order_id: 'order_e2e' }), payId);
  const link = page.locator('#billingStatus a', { hasText: 'View invoice' });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', '../invoice.html?no=' + encodeURIComponent(no));
  await expect(page.locator('#billingStatus')).toContainText('Payment done');
});
