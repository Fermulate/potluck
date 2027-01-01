# 24. Savings goals are a tracker, and hidden numbers never leave the database

- Status: accepted
- Date: 2027-01-01

## Context

Groups plan things months ahead, and expenses only help once the money is spent. [Issue 59](https://github.com/Fermulate/potluck/issues/59) asks for a way to save up together: a goal, a share per person, and everyone saying how far along they are. Potluck never holds or moves money ([ADR 15](0015-payment-links-and-cross-group-settle.md)), and how much someone has saved is more personal than what they spent at dinner, so whoever makes a goal picks who sees each person's progress and who sees the total.

## Decision

- **A tracker only.** `savings_goals` and `savings_goal_people` stand apart from `expenses` and `settlements`. Progress is self-reported; no balance, debt, total, insight or search reads it, and nothing in them becomes an expense.
- **One place decides what you may see.** `savings_goal_people` has no client grants at all. `private.savings_goal_rows(group, viewer)` is its only reader: it returns null for the total and for other people's numbers (and shares) when they are for organizers only. The screens read it through `group_savings_goals`, the backup through `export_group`, so a new path cannot forget the rule. Organizers are the owner, the admins, and whoever made the goal while they are a member.
- **Progress is never announced.** No activity line or notification is written when someone updates, and the ones about a goal (made, deleted, who sees progress changed) carry its name and never a number. Clients may read `id`, `group_id` and `updated_at` of a goal, which is all Realtime sends; `updated_at` moves on new progress only while the group may see some of it. When everything is hidden nobody is signalled, and organizers' screens ask again every 30 seconds.
- **Opening up takes a yes, and everyone is told.** Going from organizers only to everyone shows numbers people entered under a stricter promise. Once someone else has entered one, `update_savings_goal` refuses with `savings_reveal_unconfirmed` until it is sent again with `confirm_reveal`, and everyone in the goal is notified with who sees what now. Closing it again needs neither.
- **A number is saved only under the promise it was typed under.** The update sheet says who will see the number, and `set_savings_progress` takes that answer back (`people_open`, `total_open`). If the goal was opened up meanwhile, it refuses with `savings_visibility_changed` and the sheet shows the new answer first.
- **Honest wording where the two settings meet.** With people open and the total hidden, anyone can add up the rows: the total is left out, and the form says so. With people hidden and the total open, a small group can work out who saved what: the form says so, and with two people in the goal the update sheet does too.
- **Only you edit your number.** Organizers edit only people who are not on Potluck yet; claiming the seat ([ADR 19](0019-placeholder-members-and-claiming.md)) keeps the share and the number, and ends that.
- **Leaving takes your number along.** A trigger drops the person's row when they leave, are removed or close their account. The target stays, and organizers see how much of it is not covered anymore, with a way to split it again.
- **The plan can go, the goal stays.** One goal per plan (a unique `event_id`). Calling a plan off changes nothing but the day it counts down to; deleting the plan clears `event_id`, and the goal stays with the group under its name. Only an organizer deletes a goal, after a confirm. Goals work while a plan is a poll, counting down to its first possible day.
- **Blocks change nothing here.** A share is not a debt, so a goal may name two people with a block between them, like the shared group itself. Notifications from someone you blocked are dropped as everywhere. One-on-one tabs have no plans, and no goals.
- How a goal is tracked and its currency are fixed once it exists: the numbers people entered would change meaning under them.

## Considered

- **Row policies on the people table.** They can hide a row, not one column of it, and the total would still need a function. Two rules for one promise.
- **Keeping old numbers hidden after opening up, until each person agrees.** Stricter for each number, but a total that is open gives the held back ones away, and every row needs a third state. Telling everyone is plainer. They can lower or clear their number, but it has been visible by then.
- **Asking people to join a goal.** One more step for the common case, where the group already agreed.

## Consequences

- Whoever is made an admin sees hidden progress from then on, including numbers entered before. The sheet names today's organizers, not tomorrow's.
- An open total tells the group what changed: someone watching it can link a jump to whoever just said they got paid.
- Someone who leaves and comes back starts from nothing, and an organizer adds them again.
- Settings are saved whole, so of two organizers editing at once the last one wins.
- `38_savings_goals.test.sql` checks every combination for owner, admin, creator, members with and without a share, outsiders, former members and anon, and every other way in: tables, Realtime columns, feed, inbox and backup. A new reader of these tables belongs in `savings_goal_rows` and in that file.
