import { test, expect } from '@playwright/test';
import { deleteAuthUser, getApprovedTotals, getUserRow, waitFor } from './helpers';

/**
 * Registration through the real form. The browser submits name + email;
 * GoTrue's magic-link endpoint (POST /auth/v1/otp) creates the account and
 * the DB row lands in 'pending'. The form also carries the optional
 * initial RSVP counts (knowledge/stories/register-as-guest.md) — they
 * land on the row unconfirmed and stay uncounted until approval. Also
 * covers the "already registered" path (the form probes with
 * shouldCreateUser: false first).
 */

let email = '';
test.afterEach(async () => {
	if (email) {
		await deleteAuthUser(email);
		email = '';
	}
});

test.describe('register', () => {
	test('form signs a new guest up (pending, display name stored)', async ({ page }) => {
		email = `e2e-register-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@local.dev`;
		await page.goto('/register');
		await page.getByLabel('Your name').fill('Register Rita');
		await page.getByLabel('Email').fill(email);
		await page.getByRole('button', { name: /request access/i }).click();

		// Step 1 of 2 done: the session-independent "check your email" screen.
		await expect(page.getByRole('heading', { name: /check your email/i })).toBeVisible();
		await expect(page.getByText(email)).toBeVisible();

		// The account exists, unapproved, with the display name.
		const row = await getUserRow(email);
		expect(row?.status).toBe('pending');
		expect(row?.display_name).toBe('Register Rita');
		// No RSVP given: both counts stay null ("hasn't rsvp'd").
		expect(row?.party_size).toBeNull();
		expect(row?.whale_watch_party_size).toBeNull();

		// The register page fired notify-registration (dev mode locally):
		// the stamp proves the signup-time admin alert path ran.
		const stamped = await waitFor(async () => {
			const r = await getUserRow(email);
			return r?.admin_notified_at ? r : null;
		});
		expect(stamped.status).toBe('pending');
	});

	test('an initial RSVP at registration lands on the row, uncounted until approved', async ({
		page
	}) => {
		const before = await getApprovedTotals();
		email = `e2e-register-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@local.dev`;
		await page.goto('/register');

		// The form says the RSVP can be changed later.
		await expect(page.getByText(/change your rsvp/i)).toBeVisible();

		await page.getByLabel('Your name').fill('Rsvp Rita');
		await page.getByLabel('Email').fill(email);
		await page.getByLabel(/wedding/i).fill('4');
		await page.getByLabel(/whale watch/i).fill('2');
		await page.getByRole('button', { name: /request access/i }).click();
		await expect(page.getByRole('heading', { name: /check your email/i })).toBeVisible();

		// The trigger carried the counts onto the pending row — before any
		// email confirmation.
		const row = await waitFor(async () => {
			const r = await getUserRow(email);
			return r && r.party_size !== null ? r : null;
		});
		expect(row.status).toBe('pending');
		expect(row.display_name).toBe('Rsvp Rita');
		expect(row.party_size).toBe(4);
		expect(row.whale_watch_party_size).toBe(2);

		// …and they stay out of the headcounts until the row is approved.
		const after = await getApprovedTotals();
		expect(after.wedding).toBe(before.wedding);
		expect(after.whale).toBe(before.whale);
	});

	test('an out-of-range RSVP at registration is refused before any signup', async ({ page }) => {
		email = `e2e-register-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@local.dev`;
		await page.goto('/register');
		await page.getByLabel('Your name').fill('Rsvp Rita');
		await page.getByLabel('Email').fill(email);
		await page.getByLabel(/wedding/i).fill('9');
		await page.getByRole('button', { name: /request access/i }).click();

		// Friendly range error; no signup call went out — no account exists.
		await expect(page.getByText(/0 to 8/i)).toBeVisible();
		await expect(page.getByRole('heading', { name: /check your email/i })).toHaveCount(0);
		expect(await getUserRow(email)).toBeNull();
	});

	test('re-registering an existing email points to sign-in', async ({ page }) => {
		email = `e2e-register-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@local.dev`;
		// First register the email through the form.
		await page.goto('/register');
		await page.getByLabel('Your name').fill('Register Rita');
		await page.getByLabel('Email').fill(email);
		await page.getByRole('button', { name: /request access/i }).click();
		await expect(page.getByRole('heading', { name: /check your email/i })).toBeVisible();

		// Same email again: the form refuses and points to the sign-in page.
		await page.goto('/register');
		await page.getByLabel('Your name').fill('Register Rita');
		await page.getByLabel('Email').fill(email);
		await page.getByRole('button', { name: /request access/i }).click();
		await expect(page.getByText(/already exists — sign in/i)).toBeVisible();
	});
});
