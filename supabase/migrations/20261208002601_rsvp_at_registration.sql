-- RSVP at registration (knowledge/stories/register-as-guest.md,
-- knowledge/stories/rsvp-party-size.md): the register form collects the
-- optional initial RSVP counts (wedding + whale watch) alongside the name
-- and email, so a guest can RSVP before they have ever confirmed their
-- email. The counts ride along in raw_user_meta_data and handle_new_user
-- copies them onto the row; they still count toward the admin's headcount
-- only while the row is approved (the totals sum approved rows only —
-- knowledge/stories/review-registrations.md).
--
-- handle_new_user now reads two optional keys from raw_user_meta_data:
--   party_size, whale_watch_party_size — absent or JSON null stays NULL
--   ("hasn't rsvp'd"); a provided value must be a whole number 0–8, the
--   same rule the CHECK constraints enforce (a bad value raises and
--   rolls the whole signup back, like a missing display_name).
--
-- guard_user_row's INSERT branch changes with it:
--   postgres (our SECURITY DEFINER row-creation trigger, the owner
--            console / migrations) — the RSVP counts pass through, so
--            registration can carry an initial RSVP;
--   anyone else (a hand-crafted insert by an authenticated user) — the
--            counts are still forced to NULL, so a hand-crafted insert
--            can never claim a party size.
-- The UPDATE rules are unchanged: the counts remain guest-owned
-- (self-PATCH from the RSVP page, range via the CHECKs).

create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_party int;
  v_whale int;
begin
  if coalesce(meta ->> 'display_name', '') = '' then
    raise exception 'users: display_name is required in raw_user_meta_data';
  end if;

  -- Optional RSVP counts at registration. Absent or JSON null stays NULL
  -- ("hasn't rsvp'd"); a provided value must be a whole number 0–8.
  if meta ? 'party_size' and meta -> 'party_size' <> 'null'::jsonb then
    if jsonb_typeof(meta -> 'party_size') <> 'number' then
      raise exception 'users: party_size must be a whole number 0 to 8';
    end if;
    v_party := (meta ->> 'party_size')::int;
    if v_party not between 0 and 8 then
      raise exception 'users: party_size must be between 0 and 8';
    end if;
  end if;

  if meta ? 'whale_watch_party_size' and meta -> 'whale_watch_party_size' <> 'null'::jsonb then
    if jsonb_typeof(meta -> 'whale_watch_party_size') <> 'number' then
      raise exception 'users: whale_watch_party_size must be a whole number 0 to 8';
    end if;
    v_whale := (meta ->> 'whale_watch_party_size')::int;
    if v_whale not between 0 and 8 then
      raise exception 'users: whale_watch_party_size must be between 0 and 8';
    end if;
  end if;

  insert into public.users (id, email, display_name, party_size, whale_watch_party_size)
  values (new.id, new.email, new.raw_user_meta_data ->> 'display_name', v_party, v_whale);
  return new;
end;
$$;

create or replace function public.guard_user_row()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- A hand-crafted insert can never skip review or claim verification.
    new.status := 'pending';
    new.email_confirmed_at := null;
    -- RSVP counts: only the server-side row-creation path (our SECURITY
    -- DEFINER trigger, running as postgres) may set them at registration;
    -- a hand-crafted insert (authenticated) still can never claim a party
    -- size (wedding or whale watch).
    if current_user <> 'postgres' then
      new.party_size := null;
      new.whale_watch_party_size := null;
    end if;
    new.updated_at := now();
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if current_user = 'service_role' then
      -- Edge functions: status (allowed transitions only) and the two
      -- notification timestamps (last_login_link_sent_at = the link-send
      -- cooldown stamp, admin_notified_at = the admin-alert stamp).
      -- Nothing else — the RSVP counts belong to the guest themselves.
      if new.id is distinct from old.id then
        raise exception 'users: id is immutable';
      end if;
      if (new.email, new.display_name, new.email_confirmed_at, new.party_size,
          new.whale_watch_party_size) is distinct from
          (old.email, old.display_name, old.email_confirmed_at, old.party_size,
           old.whale_watch_party_size) then
        raise exception 'users: service_role may only change status, last_login_link_sent_at, or admin_notified_at';
      end if;
      if new.status is distinct from old.status
         and not ((old.status, new.status) in
                  (('pending', 'approved'), ('pending', 'rejected'),
                   ('approved', 'rejected'), ('rejected', 'approved'))) then
        raise exception 'users: disallowed status transition % -> %',
          old.status, new.status;
      end if;
    elsif current_user = 'postgres' then
      -- Owner console / migrations / our SECURITY DEFINER triggers:
      -- accepted owner bypass; the sync trigger only ever touches the
      -- guest role row, the mirror trigger only email_confirmed_at.
    elsif current_user = 'authenticated' and old.id = auth.uid() then
      -- Self: display_name, party_size and whale_watch_party_size (the
      -- two RSVP counts) only. A hand-crafted self-update of status,
      -- email, email_confirmed_at, last_login_link_sent_at, or
      -- admin_notified_at is rejected even though RLS allows the row —
      -- this is what stops a user from claiming their own verification,
      -- gaming the link cooldown, or suppressing their own admin
      -- notification. Out-of-range RSVP values trip the CHECK
      -- constraints, not this guard.
      if (new.status, new.email, new.email_confirmed_at,
          new.last_login_link_sent_at, new.admin_notified_at) is distinct from
          (old.status, old.email, old.email_confirmed_at,
           old.last_login_link_sent_at, old.admin_notified_at) then
        raise exception 'users: you may only change your own display_name, party_size, or whale_watch_party_size';
      end if;
    else
      raise exception 'users: update not allowed for role %', current_user;
    end if;
    new.updated_at := now();
    return new;
  end if;

  raise exception 'users: guard_user_row must be run as a trigger';
end;
$$;