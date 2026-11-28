# Two-person phone test — run sheet

Use this with the checklist in `pilot-checklist.md` §4–§5. Two people, two phones, mobile data only
(turn Wi-Fi off). Twenty minutes if nothing breaks, and it is fine to stop at the first failure.

**Roles.** *Sender* is the person testing SafePath as a user in difficulty. *Contact* is the trusted contact.
Swap roles for the second pass — the app must work for both, and a woman testing with a man is not the same
test as two women testing together.

**Before you start.** Both phones: SafePath open, notifications enabled, `npm run pilot:check` green on the
server, and a note-taking sheet with the time. Do not use real location data of anyone who has not agreed.

| # | Who | Do | Pass looks like | Record |
|---|-----|----|-----------------|--------|
| 1 | Sender | Add Contact by number, save a contact name "Mira" | Saved in under 30 s, no error | time |
| 2 | Contact | Sign in with that number, open Account | "…added you as a trusted contact" appears; Accept | seconds to appear |
| 3 | Sender | Tap SOS once, allow location | Panel says how many contacts were alerted — and says **not contacted** if SMS is off | exact wording, screenshot |
| 4 | Contact | Lock the phone, wait for the alert | Notification with the sender's name; tapping opens the share page | did the notification arrive? time |
| 5 | Contact | On the share page, tap "I've seen it" | Sender's panel shows "Mira has seen this" within ~15 s | seconds |
| 6 | Contact | Open location, check the map pin | Pin within ~100 m of where the sender is standing | distance |
| 7 | Sender | Walk 100 m, wait 20 s | Share page position updates | did it move? |
| 8 | Sender | "I am safe — end SOS" | Share page shows ended, no coordinates | confirm |
| 9 | Sender | Aeroplane mode, tap SOS | "No alert reached anyone" + 112 button, no endless spinner | screenshot |
| 10 | Contact | Decline an invitation (new contact, fresh number) | Invitation disappears; re-adding does not re-invite | confirm |
| 11 | Both | Deny location permission, send SOS | Alert still goes, message says location unavailable | confirm |
| 12 | Sender | Remove the contact, then send SOS | 409: "Add a trusted contact", and Contact no longer sees alerts | confirm |

**Stop the test and report a blocker if** any of these happen: an SOS reports success when no message arrived;
the share page still shows a location after the SOS ends; a contact can see an alert without accepting; the
app hangs for more than 10 seconds on any button; or the 112 link does not open the dialler.

**What to write down.** Phone model, Android/iOS version, network (4G/5G), the times from the table, and for
every failure the exact on-screen text. "It did not work" is not a finding anyone can fix.

**Afterwards.** Cancel any SOS left active, delete the test contacts, and note anything that only worked on
Wi-Fi. Do not publish screenshots with real numbers, names or locations.
