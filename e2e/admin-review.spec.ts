import { test, expect } from '@playwright/test';
import {
	ADMIN_EMAIL,
	confirmEmail,
	createUnconfirmedUser,
	deleteAuthUser,
	getApprovedTotals,
	getRoleNames,
	getUserRow,
	openAuthLink,
	waitFor
} from './helpers';

/**
 * The admin registrations page: RBAC-gated list, and the approve/reject
 * actions that drive the approval state machine (and the guest-role sync
 * trigger) through the registration-decision edge function.
 */

const created: string[] = [];
test.afterEach(async () => {
	for (const email of created.splice(0)) await deleteAuthUser(email);
});

async function makeConfirmedPendingUser(name: string): Promise<string> {
	const email = await createUnconfirmedUser(name);
	created.push(email);
	await confirmEmail(email); // email confirmed first (one of the two orders of the gates)
	const row = await getUserRow(email);
	expect(row?.status).toBe('pending');
	expect(row?.email_confirmed_at).not.toBeNull();
	return email;
}

async function signInAsAdmin(page: import('@playwright/test').Page): Promise<void> {
	await openAuthLink(page, ADMIN_EMAIL, 'magiclink');
	await expect(page).toHaveURL('/');
	await page.goto('/registrations');
	await expect(page.getByRole('heading', { name: /registrations/i })).toBeVisible();
}

test.describe('admin registration review', () => {
	test('admin approves a confirmed pending registration', async ({ page }) => {
		const email = await makeConfirmedPendingUser('Carol Approve');
		await signInAsAdmin(page);

		const row = page.locator('tr', { hasText: email });
		await expect(row).toBeVisible();
		await row.getByRole('button', { name: 'Approve' }).click();

		// UI feedback + the row's badge flip to approved.
		await expect(page.getByRole('status')).toContainText(/approved/i);
		await expect(row.locator('.badge')).toHaveText('approved');

		// The write went through: status approved AND the guest role granted.
		const after = await waitFor(async () => {
			const r = await getUserRow(email);
			return r && r.status === 'approved' ? r : null;
		});
		expect(await getRoleNames(after.id)).toContain('guest');
	});

	/**
	 * The two gates (email confirmed + admin vouches) have no fixed order:
	 * approving an unconfirmed registration is allowed — Approve is enabled
	 * on the unconfirmed row, the approval itself does NOT confirm the
	 * email, and the guest's login link doubles as the confirmation: GoTrue
	 * confirms the unconfirmed email when the magiclink is redeemed, and the
	 * mirror trigger fills users.email_confirmed_at (same journey as
	 * supabase/tests/flows.sh's main path).
	 */
	test('admin approves an unconfirmed registration; the login link confirms the email', async ({
		page
	}) => {
		const email = await createUnconfirmedUser('Early Eva');
		created.push(email);
		expect((await getUserRow(email))?.email_confirmed_at).toBeNull();
		await signInAsAdmin(page);

		// Unconfirmed pending row: both actions available (no disabled Approve).
		const row = page.locator('tr', { hasText: email });
		await expect(row).toBeVisible();
		await expect(row.getByRole('button', { name: 'Approve' })).toBeEnabled();
		await expect(row.getByRole('button', { name: 'Reject' })).toBeEnabled();

		await row.getByRole('button', { name: 'Approve' }).click();
		await expect(page.getByRole('status')).toContainText(/approved/i);
		await expect(row.locator('.badge')).toHaveText('approved');

		// Approved + guest role granted, but approving did not confirm the email.
		const after = await waitFor(async () => {
			const r = await getUserRow(email);
			return r && r.status === 'approved' ? r : null;
		});
		expect(await getRoleNames(after.id)).toContain('guest');
		expect(after.email_confirmed_at).toBeNull();

		// The guest clicks their login link: GoTrue confirms the email on
		// redeem, the mirror trigger mirrors it onto the profile row, and the
		// approved guest lands on the invitation.
		await openAuthLink(page, email, 'magiclink');
		await expect(page).toHaveURL('/');
		await expect(page.getByRole('heading', { name: /welcome, early eva/i })).toBeVisible();
		const confirmed = await waitFor(async () => {
			const r = await getUserRow(email);
			return r && r.email_confirmed_at ? r : null;
		});
		expect(confirmed.email_confirmed_at).not.toBeNull();
	});

	test('admin rejects a confirmed pending registration', async ({ page }) => {
		const email = await makeConfirmedPendingUser('Dave Reject');
		await signInAsAdmin(page);

		const row = page.locator('tr', { hasText: email });
		await expect(row).toBeVisible();
		await row.getByRole('button', { name: 'Reject' }).click();

		await expect(page.getByRole('status')).toContainText(/rejected/i);
		await expect(row.locator('.badge')).toHaveText('rejected');

		const after = await waitFor(async () => {
			const r = await getUserRow(email);
			return r && r.status === 'rejected' ? r : null;
		});
		expect(await getRoleNames(after.id)).not.toContain('guest');
	});

	// The admin notification email deep-links into this page
	// (?approve=<id> / ?reject=<id>): the link is a confirm prompt only —
	// the decision still goes through registration-decision.
	test('approve deep link prompts and approves', async ({ page }) => {
		const email = await makeConfirmedPendingUser('Eve DeepLink');
		created.push(email);
		const before = await getUserRow(email);
		if (!before) throw new Error(`missing user row for ${email}`);
		await signInAsAdmin(page);

		await page.goto(`/registrations?approve=${before.id}`);
		await expect(page.getByRole('heading', { name: /registrations/i })).toBeVisible();

		// The banner names the guest before any state change.
		const banner = page.locator('.decision-banner');
		await expect(banner).toContainText(/approve eve deeplink/i);
		await expect(banner).toContainText(email);

		await banner.getByRole('button', { name: 'Approve' }).click();

		// Banner consumed, row flipped, deep-link param stripped.
		await expect(banner).toHaveCount(0);
		await expect(page.getByRole('status')).toContainText(/approved/i);
		await expect(page.locator('tr', { hasText: email }).locator('.badge')).toHaveText('approved');
		expect(page.url()).not.toContain('approve=');

		const after = await waitFor(async () => {
			const r = await getUserRow(email);
			return r && r.status === 'approved' ? r : null;
		});
		expect(await getRoleNames(after.id)).toContain('guest');
	});

	test('reject deep link prompts and rejects', async ({ page }) => {
		const email = await makeConfirmedPendingUser('Frank DeepLink');
		created.push(email);
		const before = await getUserRow(email);
		if (!before) throw new Error(`missing user row for ${email}`);
		await signInAsAdmin(page);

		await page.goto(`/registrations?reject=${before.id}`);
		const banner = page.locator('.decision-banner');
		await expect(banner).toContainText(/reject frank deeplink/i);

		await banner.getByRole('button', { name: 'Reject' }).click();

		await expect(banner).toHaveCount(0);
		await expect(page.locator('tr', { hasText: email }).locator('.badge')).toHaveText('rejected');
		expect(page.url()).not.toContain('reject=');
	});

	test('deep link for an unknown registration shows a notice', async ({ page }) => {
		await signInAsAdmin(page);

		await page.goto('/registrations?approve=99999999-9999-9999-9999-999999999999');
		const banner = page.locator('.decision-banner');
		await expect(banner).toContainText(/couldn.t find that registration/i);
		await banner.getByRole('button', { name: 'Got it' }).click();
		await expect(banner).toHaveCount(0);
	});

	/**
	 * Headcount: the table shows each guest's RSVP counts (the Wedding and
	 * Whale columns; each column's null default renders as an em dash
	 * until they've rsvp'd), and a total per event over APPROVED rows in
	 * which an unset (null) count counts for zero — rejecting a guest
	 * keeps their numbers in the row but drops them from the totals.
	 */
	test('the table shows per-event counts and headcount totals of approved rsvps', async ({
		page
	}) => {
		const email = await makeConfirmedPendingUser('Headcount Hattie');
		await signInAsAdmin(page);

		// Approve Hattie so she can rsvp.
		let row = page.locator('tr', { hasText: email });
		await expect(row).toBeVisible();
		await row.getByRole('button', { name: 'Approve' }).click();
		await expect(page.getByRole('status')).toContainText(/approved/i);
		await expect(row.locator('.badge')).toHaveText('approved');

		// She hasn't rsvp'd yet: both count cells are null (the columns'
		// defaults) and the totals count her for zero — the baseline.
		const baseline = await getApprovedTotals();
		await expect(row.getByRole('cell', { name: '—' })).toHaveCount(2);
		await expect(
			page.getByText(
				new RegExp(
					`expected headcount: ${baseline.wedding} wedding · ${baseline.whale} whale`,
					'i'
				)
			)
		).toBeVisible();

		// She RSVPs through the guest page (the landing card link, scoped
		// to the card — the nav carries an RSVP link too):
		// four to the wedding, two to the whale watch.
		await openAuthLink(page, email, 'magiclink');
		await expect(page).toHaveURL('/');
		await page.locator('.card').getByRole('link', { name: /rsvp/i }).click();
		await expect(page).toHaveURL('/rsvp');
		await page.getByLabel(/wedding/i).fill('4');
		await page.getByLabel(/whale watch/i).fill('2');
		await page.getByRole('button', { name: /save rsvp/i }).click();
		await expect(page.getByText(/thank you/i)).toBeVisible();
		await expect.poll(async () => (await getUserRow(email))?.party_size).toBe(4);
		await expect.poll(async () => (await getUserRow(email))?.whale_watch_party_size).toBe(2);

		// …and the admin's table shows her numbers with matching totals.
		await signInAsAdmin(page);
		await expect(page.getByRole('columnheader', { name: 'Wedding' })).toBeVisible();
		await expect(page.getByRole('columnheader', { name: 'Whale' })).toBeVisible();
		row = page.locator('tr', { hasText: email });
		await expect(row).toBeVisible();
		const cells = row.getByRole('cell').filter({ hasText: /^[0-9]+$/ });
		await expect(cells).toHaveCount(2);
		await expect(cells).toHaveText(['4', '2']);

		const total = await getApprovedTotals();
		expect(total.wedding).toBe(baseline.wedding + 4);
		expect(total.whale).toBe(baseline.whale + 2);
		await expect(
			page.getByText(
				new RegExp(`expected headcount: ${total.wedding} wedding · ${total.whale} whale`, 'i')
			)
		).toBeVisible();

		// Rejecting her keeps her numbers in the table but drops them from
		// the totals (only approved rows count) — back to the baseline.
		await row.getByRole('button', { name: 'Reject' }).click();
		await expect(page.getByRole('status')).toContainText(/rejected/i);
		await expect(row.locator('.badge')).toHaveText('rejected');
		await expect(cells).toHaveText(['4', '2']);

		const totalAfter = await getApprovedTotals();
		expect(totalAfter).toEqual(baseline);
		await expect(
			page.getByText(
				new RegExp(
					`expected headcount: ${totalAfter.wedding} wedding · ${totalAfter.whale} whale`,
					'i'
				)
			)
		).toBeVisible();
	});
});
