-- Signing up from a group's invite joins the group, without one more tap.
--
-- The exception is a group with a seat saved for someone not on Potluck yet: the new account may
-- be that person, and `private.claim_placeholder` refuses an account that is already in the
-- group, so joining first would cost them their seat and its history. The same goes for a claim
-- link, which hands over a seat. Those return null and the invite page asks as it did before.
-- Nobody is told whose seat it is, or asked (ADR 19).
--
-- New: public.join_after_sign_up. Joining itself is still public.accept_invite, unchanged.

create or replace function public.join_after_sign_up(code text) returns uuid
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  uid uuid := private.require_user();
  inv public.group_invites;
begin
  select * into inv from public.group_invites i where i.code = join_after_sign_up.code;
  if inv.id is null then
    raise exception using message = 'invite_not_found', detail = 'This invite link is not valid', errcode = 'PT404';
  end if;

  -- Already in: a seat saved for their email was taken over when they confirmed it.
  if exists (select 1 from public.group_members m where m.group_id = inv.group_id and m.user_id = uid) then
    return inv.group_id;
  end if;

  if inv.placeholder_id is not null or exists (
    select 1 from public.group_members m
    join public.profiles p on p.id = m.user_id
    where m.group_id = inv.group_id and p.is_placeholder
  ) then
    return null;
  end if;

  return public.accept_invite(join_after_sign_up.code);
end;
$$;

revoke execute on function public.join_after_sign_up(text) from public, anon;
grant execute on function public.join_after_sign_up(text) to authenticated, service_role;
