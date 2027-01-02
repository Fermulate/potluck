# 24. Savings goals are a tracker, and hidden numbers never leave the database

- Status: accepted
- Date: 2027-01-01

## Context

Groups plan trips and events months ahead, while expenses only help after money is spent. [Issue 59](https://github.com/Fermulate/potluck/issues/59) asks for savings goals: a target, a share per person, and self-reported progress. Potluck never holds or moves money ([ADR 15](0015-payment-links-and-cross-group-settle.md)). Because personal savings are more sensitive than a dinner split, whoever creates a goal chooses who sees each person's progress and who sees the total.

## Decision

- **Tracker only.** `savings_goals` and `savings_goal_people` stand apart from `expenses` and `settlements`. Progress is self-reported. Balances, debts, totals, insights and search ignore it, and nothing becomes an expense.
- **One reader enforces visibility.** `savings_goal_people` has no client grants. Every client read (`group_savings_goals` and `export_group`) goes through `private.savings_goal_rows(gid, viewer)`, which returns null for the total, `uncovered_cents`, and other people's `saved` and `share_cents` when restricted to organizers. Organizers (`private.savings_organizers`) are the group's owner and admins, plus `created_by` while they remain a member.
- **Silent progress updates.** Progress updates write no activity entry and send no notification. Goal activity (`savings.created`, `savings.visibility_changed`, `savings.deleted`) and notifications (`savings.created`, `savings.visibility_changed`, `savings.removed`) carry the goal's name and never a number. Members can select only `id`, `group_id` and `updated_at` on `savings_goals` for Realtime, and `set_savings_progress` bumps `updated_at` only while `people_open` or `total_open` is true. When both are false, Realtime emits nothing and organizers' open screens poll every 30 seconds.
- **Confirm and notify when opening up.** Switching `people_open` or `total_open` from false to true exposes numbers entered under a stricter rule. If another real member (not the caller, not a placeholder) has `saved > 0`, `update_savings_goal` raises `savings_reveal_unconfirmed` until resent with `confirm_reveal: true`. Opening either flag notifies everyone with a share (`savings.visibility_changed`). Tightening back to organizers only needs no confirmation and sends no notification; both directions log `savings.visibility_changed` in activity.
- **Writes check the promise shown on screen.** The progress sheet states who will see the number, and `set_savings_progress` sends `people_open` and `total_open` back. If visibility opened up meanwhile, the RPC raises `savings_visibility_changed` so the viewer sees the new audience before saving.
- **Honest UI where settings conflict.** With people open and total hidden, anyone can add up the rows, and the form says so. With people hidden and total open, a small group can deduce who saved what; the form says so, and with two or fewer people the update sheet warns too.
- **Only you edit your number.** Organizers may update progress only for placeholders (people not on Potluck yet). Claiming the seat ([ADR 19](0019-placeholder-members-and-claiming.md)) keeps the share and saved amount and ends organizer edits.
- **Leaving deletes your progress.** Triggers on `group_members` (delete) and `profiles` (`deleted_at`) delete the person's `savings_goal_people` rows. The target stays put; on amount goals, organizers see `uncovered_cents` and can split it again. Organizers taking someone out of a goal deletes their row too, and `savings.removed` tells them if they had entered a number.
- **Goals outlive their plan.** One goal per plan (unique `event_id`). While a plan polls, `due_on` is null, since nobody has picked a day yet; once scheduled, it follows the plan's date in its time zone. Renaming a plan renames its goal (trigger `events_rename_savings`). Calling a plan off clears `due_on` and keeps the goal. Deleting a plan clears `event_id` so the goal stays on the group's Plans tab under its stored name, and older activity and notifications about it lead there (trigger `events_unlink_savings`). Only organizers can delete a goal, after confirmation.
- **Blocks do not split goals.** Shares are not debts, so blocked members can share a goal, while notifications from a blocked actor are dropped as everywhere. One-on-one tabs have no goals (`savings_needs_group`).
- **Fixed mode and currency.** Changing `tracks` (`amount` vs `percent`) or `currency` after creation would change the meaning of stored numbers, so `update_savings_goal` ignores them.

## Considered

- **RLS on `savings_goal_people`.** Row policies cannot hide individual columns, and the aggregate total would still need a definer function, splitting one rule in two.
- **Holding back old numbers on reveal until each person opts in.** Stricter per row, but an open total still reveals held-back numbers and adds a third state per row. Confirming and notifying everyone is simpler; members can lower or clear their number afterward, though it was visible until then.
- **Opt-in invitations per goal.** Adds friction for the common case where the group already agreed.

## Consequences

- Promoting a member to admin grants organizer access to hidden progress entered earlier. The sheet names current organizers, not future ones.
- Watching an open total live can reveal who just updated.
- Leaving and rejoining starts from zero and requires an organizer to add the person back.
- The edit form sends every setting, so concurrent edits by two organizers are last-writer-wins.
- `supabase/tests/38_savings_goals.test.sql` tests all four visibility combinations across every role, outsider, former member and anon, plus table grants, Realtime columns, activity, notifications and backups. Any new reader must go through `private.savings_goal_rows` and be tested there.
