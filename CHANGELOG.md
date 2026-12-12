# Changelog

What changed in each release of pforte. Newest first. While the version starts with 0, breaking changes can happen in any
release: read the entry before you update, and back up the database first (migrations cannot be undone).

The entry of a release becomes the text of its GitHub release. Changes that are not released yet are collected under
"Unreleased" and turned into the entry of the version by `scripts/release.sh` (see [docs/releasing.md](docs/releasing.md)).

## Unreleased

## 0.5.1 (2026-12-12)

**Before you update:** nothing to do. This release has no migration, no new or changed setting and no new texts for a
`locales` folder. The admin API has one new, optional parameter; an answer without it is as it was, and what
applications receive is unchanged.

### Added

- **The admin API: the list of users can carry their claims.** `GET /admin/users?include=claims` gives every user of
  the answer `claims`: the values by claim type, as `GET /admin/users/{id}/claims` answers with them, and `{}` for a
  user without any. Until now a caller that had to know who carries which value asked once per user. A sync that
  decides by a claim, such as the number of a partner whose record is suspended, did that at every run for every user
  it had not just written. The parameter works with `cursor` and with `page`, and with every filter. pforte reads the
  claims of a page in one statement, whatever the size of the page, and reads the users of an answer and their claims
  as of one moment: a change that somebody makes meanwhile is in the answer whole or not at all. The `directory` scope
  is enough, as for the claims of one user. Without the parameter the answer has no `claims` and costs what it did.
  See [syncing users](docs/syncing-users.md#people-who-are-no-longer-in-the-source).

## 0.5.0 (2026-12-12)

**Before you update:** back up the database. This release has two migrations (who locked a user, and the language a
person chose); run them with `pforte migrate`, or let `MIGRATE_ON_START` do it. No setting is new or changed, and
nothing is removed from the admin API or from what applications receive. These changes can affect what you already run,
and each is described below:

- **A sync or an import no longer overwrites a language a person chose themselves** on the account pages. A source
  that should follow reads the new field `languageSetByUserAt`.
- **The request log no longer shows what somebody searched for in the list of users.** The values of `search`, of
  `claimValue` and of the admin API's `claim` appear as `REDACTED`. If you search your logs for such a value, it is
  not there any more.
- **One page of the administration, the list of users, now runs a script**, the second of pforte's pages after the
  one for passkeys. pforte serves it under `/assets/`, as it serves the other, and the policy of that one page names
  it. Nothing has to be set up for it, and the list works with the script blocked.
- **An address of the list of users that somebody kept still opens**, but a `cursor` in it is ignored: the list has
  numbered pages now, and starts with ten users sorted by name where it showed 25 in the order they were created.

These show without your doing: the list of users in the administration has a search field, filters, headings that sort
and a bar with pages; the form of a user saves profile and claims with one button beside its heading, also for a new
user, and has a row with a tick box for every claim type; the forms of clients and claim types have their buttons
beside their headings too; the page of a locked user says who locked them; and the overview of the account pages has
*Change language*. The admin API has three new fields on a user (`lockedAt`, `lockedBy`, `languageSetByUserAt`), new
parameters on `GET /admin/users` (`claimSet`, `claimNotSet`, and `page` with `sort` and `order`, whose answer has
`total`), an optional `claims` on `POST /admin/users` and `PATCH /admin/users/{id}`, and an optional `ifOwnLockAt` on
`POST /admin/users/{id}/unlock`. A sync that unlocks the people it locked can now tell its own locks from an
administrator's, and should. There are new and changed texts for an installation with a `locales` folder; the entries
below name them.

### Added

- **Account pages: a person chooses their language.** The account pages, the e-mails and the SMS come in the language
  stored for a person, and a person could not change it: whoever was created without one had English, whatever their
  application and their browser said. *Change language* on the Overview now lists the languages of the installation,
  each in its own words. Selectable are the languages with texts whose code is two or three letters, which is what
  the admin API takes as the language of a user, and the language the person has: a language you added with a
  region, such as `pt-BR.json`, is not in the list. The choice holds wherever the person's language does, the sign-in pages included where the
  application asks for no other, and it is recorded as `user.language.change`. What to know:
  - **This update has a migration** (one column on `users`); run it with `pforte migrate`, or let
    `MIGRATE_ON_START` do it.
  - **A sync or an import no longer overwrites a language a person chose themselves**, as with a phone number the
    person chose: `PUT /admin/users/by-email/{email}` ignores `language` for that person and applies the rest. A
    source that should follow reads the new field `languageSetByUserAt` of a user. An administrator can still
    change the language, in the administration or with `PATCH /admin/users/{id}`.
  - **The account pages still do not follow the application** (`ui_locales`): the link to them takes no language.
    That is the second half of [#109](https://github.com/progwise/pforte/issues/109) and is not decided.
  - For an installation with a `locales` folder: the texts `account.profile.note` and
    `account.profile.noteOwnPhone` changed, and new are `account.profile.changeLanguage`,
    `account.language.title`, `account.language.help`, `account.language.label`, `account.language.save`,
    `account.language.saved`, `account.language.invalid`, `account.language.unavailable`,
    `account.language.unavailableNote`, `manage.fact.languageOwn` and `manage.fact.languageOwnNote`. A language you added yourself shows the new texts in English until its file has
    them ([the account pages](docs/account.md)).
- **The admin API says who locked a user, so a sync can tell its own lock from an administrator's.** A user said
  `status: "locked"` and nothing more. A sync that locks the people who are gone from its source and unlocks them when
  they are back could not tell its locks from one an administrator had set by hand, and lifted that one too at its
  next run. A user now has `lockedAt` and `lockedBy`, in `GET /admin/users`, `GET /admin/users/{id}` and every other
  answer that is a user: `lockedBy` is `{ "type": "client", "id": "<client_id>" }` for an application and
  `{ "type": "user", "id": "<id>" }` for an administrator, as the audit log names an actor. Both are `null` for a user
  who is not locked. The rule for a sync, **unlock only what you locked yourself**, and the script that follows it are
  in [syncing users](docs/syncing-users.md#people-who-are-no-longer-in-the-source). The page of a person in the
  administration says since when they are locked and by whom. What to know:
  - **This update has a migration** (two columns on `users`); run it with `pforte migrate`, or let
    `MIGRATE_ON_START` do it. For the users who are locked at that moment it takes who locked them from the newest
    `user.lock` event of the audit log. Where the log has none, `lockedBy` stays `null`, and a sync reads that as
    "not mine".
  - **`POST /admin/users/{id}/unlock` takes an optional `ifOwnLockAt`**, the `lockedAt` of the user as the caller
    read it. The lock is then lifted only if it is still that lock and the caller set it; otherwise the answer is
    `409` and nothing changes. So a lock an administrator sets between the reading of a run and its call stays.
    Without a body the call is as it was.
  - **A sync that already unlocks** should compare `lockedBy.id` with its own `client_id` from now on, unlock with
    `ifOwnLockAt`, and unlock only people whose update pforte accepted. One that keeps its own list of whom it
    locked can drop the list. The script of the guide does all three and ends with an error when pforte refuses a
    lock or an unlock.
  - **Deactivating a locked user ends the lock**: activated again, they are not locked, as before, and the time of
    the lock is no longer kept in the meantime.
  - For an installation with a `locales` folder, new texts: `manage.fact.locked`, `manage.fact.lockedBy.user`,
    `manage.fact.lockedBy.client`, `manage.fact.lockedBy.system` and `manage.fact.lockedBy.unknown`
    ([#135](https://github.com/progwise/pforte/issues/135)).
- **Administration: a new user can be given claims, and a user's page has one button to save.** The form for a new user
  had no field for claims, and the user's page had two forms: *Save* sent the profile alone, what was typed into the
  claims was dropped without a word, and the page said "Nothing was changed." Both pages now have the same form with
  the profile and the claims, and *Create user* and *Save changes* save the two together, or nothing at all.
  - **The claims are a table with a row for every claim type**, by name: a box *Include* that says whether the person
    has the claim, the name with its description, and the field for the value, with its format and one value per line
    where a claim can have several. A new user starts with no box ticked, a user's page with the boxes of the claims
    the person has. Unticking a claim the person has removes it when the form is saved, and not before, whatever its
    field holds then: the box decides. A claim you did not touch keeps the value it has, also when a sync changed it
    while the page was open.
  - **The form never guesses.** The pages run no script, as before, so a field stays open while its box is not ticked.
    A ticked box without a value is refused at its row, and so is a value beside a box that is not ticked, for a
    claim the person does not have: nothing is saved, everything that was typed is still in the form, line for line,
    and the page opens at that row. The same goes for a value that does not fit its claim type.
  - **"Cancel" and the button that saves are beside the heading of the form**, *Cancel* on the left, and no longer
    below the last claim. On a screen that is wide and high enough the heading stays in sight while the form is
    scrolled; on a phone it scrolls away, and each claim has its field below its name. *Cancel* leads back to the list
    as you left it ([#142](https://github.com/progwise/pforte/issues/142)).
  - **In the admin API, `POST /admin/users` and `PATCH /admin/users/{id}` take an optional `claims`** with the rules
    of `PUT /admin/users/{id}/claims` (a type that is not named is left alone, an empty list removes its values), in
    one transaction with the profile; their answers are as they were, and the `directory` scope is enough for it.

  **Nothing needs doing.** For an installation with a `locales` folder: the texts `manage.user.save` and
  `manage.claims.help` changed, `manage.claims.save` and `manage.claims.saved` are not shown any more (a file that
  replaces them still loads), and new are `manage.user.edit`, `manage.claims.include`, `manage.claims.includeNamed`,
  `manage.claims.name`, `manage.claims.value`, `manage.claims.valueMissing`, `manage.claims.notIncluded` and
  `manage.claims.perLine` ([the administration](docs/administration.md#users),
  [#128](https://github.com/progwise/pforte/issues/128)).

### Changed

- **Administration: the list of users can be searched, filtered, sorted and paged, and the way back from a user leads to
  where you were.** The list said little about where in a result you were, a claim could only be filtered by an exact
  value, and opening a user lost the search. Now a search field is above the list; below it the status and a claim
  filter with the conditions *Set*, *Not set* and *Equals*; the headings sort by name, e-mail, status and last sign-in
  in both directions; and a bar below the table says which users of how many are shown, with 10, 25, 50 or 100 per
  page, the page, and the steps back and forth. Filters and order apply to all users before the page is cut out.
  Everything the list shows is in its address, and the pages of a user carry it along: *Back to the list* leads to
  the same filters, order and page, also after saving or an action, and the list stands where it stood. What to know:
  - **The list of users now runs a script**, the second of pforte's pages after the one for passkeys: one file served
    by pforte, allowed in the policy of that one page by its exact address, making no requests. It applies a filter
    when it is chosen, keeps the cursor in its field and puts the list back where it stood. Every other page of the
    administration keeps the policy without script, and the list works with the script blocked: the Enter key and
    the buttons send the filters, and the way back leads to the row of the user
    ([the scripts](docs/security.md#scripts)).
  - **The list starts with ten users, sorted by name**, where it showed 25 in the order they were created. An
    address of the old list still works: `claimType` with `claimValue` is read as *Equals*; `cursor` is ignored.
  - **In the admin API, `GET /admin/users` has more filters and a second way to page.** `claimSet=<type>` and
    `claimNotSet=<type>` find who has or lacks a claim. With `page` (and `sort`, `order`) the answer is a numbered
    page of the sorted list with `total`, the number of users the filters match. Paging with `cursor` is as it was,
    and is still the way to read everybody; the two cannot be combined.
  - **The request log no longer shows what was searched for.** The values of `search`, of `claimValue` and of the
    admin API's `claim` appear as `REDACTED`, in the addresses of the administration and of the admin API alike: the
    pages of a user now carry the list in their address, and a name, an e-mail address or a claim value would
    otherwise stand in the log beside the user who was opened ([logs](docs/security.md#logs)). If you search your
    logs for such a value, it is not there any more.
  - **Nothing needs doing.** For an installation with a `locales` folder: the texts `manage.users.search`,
    `manage.users.claimAny`, `manage.users.claimValue` and `manage.users.find` changed, `manage.users.more` is not
    shown any more (a file that replaces it still loads), and new are `manage.users.searchLabel`,
    `manage.users.filters`, `manage.users.claimMode`, `manage.users.claimSet`, `manage.users.claimNotSet`,
    `manage.users.claimEquals`, `manage.users.claimValueHint`, `manage.users.sortAscending`,
    `manage.users.sortDescending`, `manage.users.pages`, `manage.users.perPage`, `manage.users.range`,
    `manage.users.page`, `manage.users.pageNumber`, `manage.users.pageOf`, `manage.users.previous`,
    `manage.users.next`, `manage.users.show` and `manage.user.backToList`
    ([the administration](docs/administration.md#users), [#136](https://github.com/progwise/pforte/issues/136)).

- **Administration: the forms of clients and claim types have their buttons beside their headings.** *Create client*
  with *Cancel* is beside the heading of the form for a new client, *Create claim type* beside "New claim type", and
  *Cancel* with *Save* beside the name of a claim type. On the page of a client, *Save* is beside "Settings" and *Save
  claims* beside the claims the client receives: the two are still saved each by their own, and each button is in the
  form it sends. None of these headings stays in sight while the page is scrolled; that is for the form of a user,
  which is the long one. **Nothing needs doing** ([#142](https://github.com/progwise/pforte/issues/142)).

### Fixed

- **Administration: a user's page no longer shows a person without claims when the claims could not be read.** When
  the claims of a person or the claim types could not be read, the page of a user took that for "none": it showed
  the person without claims, or a form that could add none, and the form for a new user did the same. Both now say
  that something went wrong. Saving the profile left the claims untouched. But while the claims could not be read,
  the page showed an empty field for every claim type, and "Save claims" on such a page removed the claims the
  person had.
- **Administration: the page of an application no longer says that there are no claim types when they could not be
  read.** It took a reading that failed for "none" and showed "No claim types exist yet." with nothing to tick. It now
  says that something went wrong. Nothing was written by it. The pages of a machine and of the built-in client, which
  receive no claims, do not read the claim types and show as before.

## 0.4.0 (2026-12-10)

**Before you update:** back up the database. This release has two migrations (the phone number a person chose, and the
table for pictures); run them with `pforte migrate`, or let `MIGRATE_ON_START` do it. No setting is new or changed, and
nothing is removed from the admin API or from what applications receive. These changes can affect what you already run,
and each is described below:

- **A proxy in front of pforte has to let an upload of a little more than 10 MB through**, or people cannot upload a
  picture. Caddy does. nginx allows 1 MB unless `client_max_body_size` says otherwise, and it counts the form around
  the file as well: set `client_max_body_size 11m`, not `10m`.
- **Applications that ask for the scope `profile` get a new claim, `picture`**, for a person who gave themselves one.
  Its address is fetched without a sign-in.
- **Where pforte sends SMS, a sync or an import no longer overwrites a phone number a person chose themselves.** A
  source that should follow reads the new field `phoneSetByUserAt`.
- **One e-mail is new and cannot be turned off:** the one that tells a person their mobile number was changed.

Two things show without your doing: the overview of the account pages has *Add a picture*, and, where pforte sends
SMS, *Change number*. The admin API has two new fields on a user (`picture`, `phoneSetByUserAt`) and one new request
(`DELETE /admin/users/{id}/picture`). The image has a new package with compiled code (`sharp`) and is built on Alpine
3.25. There are new and changed texts for an installation with a `locales` folder; the entries below name them.

### Added

- **A person changes their mobile number themselves, on the account pages.** The overview was read-only: a new number
  had to come from the back office or from the system the users are synced from, and until it did, the person's codes
  went by SMS to a number they no longer had. Next to the number the overview now has *Change number* (*Add a number*
  for somebody without one). The person types the new number with its country code, gets a code by SMS at that number
  and enters it; the number is then stored and confirmed, and their codes go there. Until the code is entered nothing
  changes, so a mistyped number costs one message. It needs a sign-in with a code or a passkey that is at most five
  minutes old, the person is told of the change by e-mail, and it is in the audit log as `user.phone.change`. **Only
  where pforte sends SMS**; without `SMS_PROVIDER` the overview is as it was. A person cannot remove their number, and
  name, e-mail address and language stay the organisation's
  ([the account pages](docs/account.md), [#124](https://github.com/progwise/pforte/issues/124)).
- **A number a person chose is theirs: a sync or an import no longer overwrites it.** `PUT
  /admin/users/by-email/{email}` ignores `phone` for a person who changed their number themselves, and says `unchanged`
  when nothing else differs. Otherwise a source that still has the old number would put it back at its next run.
  **If your source should follow, read the number from pforte:** a user has the new field `phoneSetByUserAt` (a time,
  or `null`). An administrator can still correct the number, in the administration or with `PATCH /admin/users/{id}`;
  the person's page there says when the person chose it. For everybody who never changed their number, the sync and
  the import work as before ([whose number it is](docs/sms.md#whose-number-it-is)).

  With it come a migration (a column for the person, a kind of code), which pforte applies at start, the cookie
  `pforte_account_phone` (the number that waits for its code, 10 minutes, [cookies](docs/security.md#cookies)), and new texts
  for an installation with a `locales` folder: `account.profile.noteOwnPhone`, `account.profile.changePhone`,
  `account.profile.addPhone`, the texts under `account.phoneChange.`, `mail.phoneChanged.subject` and
  `mail.phoneChanged.text`, and in the administration `manage.fact.phoneOwn` and `manage.fact.phoneOwnNote`. A
  language you added shows them in English until it has them.

- **A person gives themselves a picture, and applications get it as the claim `picture`.** pforte had no picture of
  anybody, so applications showed a generated pattern or a name only. The overview of the account pages now has
  *Add a picture*: the person uploads a JPEG, PNG or WebP of up to 10 MB, and pforte makes a square JPEG of 512 pixels
  from it, without what the camera noted in the file (place, time, device). An application that asks for the scope
  `profile` gets the address of that picture in the ID token and at the userinfo endpoint; a person without a picture
  has no such claim. The address is served **without a sign-in**, cannot be guessed and changes with every new
  picture. Only the person sets their picture; an administrator can remove one, on the person's page in the
  administration or with the new `DELETE /admin/users/{id}/picture`, and a user of the admin API has the new field
  `picture` (the address, or `null`). It needs a sign-in with a code or a passkey that is at most five minutes old, is
  limited to ten uploads an hour for a person, and is in the audit log as `user.picture.set` and `user.picture.remove`
  ([the account pages](docs/account.md#a-picture), [a person's picture](docs/security.md#a-persons-picture),
  [#123](https://github.com/progwise/pforte/issues/123)).

  With it come a migration (a table for the pictures, a column for the person), which pforte applies at start, and a
  new package in the image, `sharp`, which reads the pictures. **If pforte runs behind a proxy, it has to let the file
  of up to 10 MB and the form around it through** (nginx: `client_max_body_size 11m`;
  [the account pages](docs/account.md#a-picture)). Pictures are in the database, so its backup has them. For an
  installation with a `locales` folder: the text `account.profile.note` now says that the picture can be changed here,
  so a text of your own under this key needs the same change; new are
  `account.profile.picture`, `account.profile.noPicture`, `account.profile.changePicture`, `account.profile.addPicture`
  and the texts under `account.picture.`, and in the administration `manage.fact.picture`, the texts under
  `manage.picture.` and `manage.flash.pictureRemoved`.

### Changed

- **A client with several redirect URIs may leave `redirect_uri` out of its token request when it uses PKCE.** A client
  with one could do so before. A `redirect_uri` that is sent and is not the one of the sign-in is refused as before. It
  comes with an update of the library pforte is built on, and follows OAuth 2.1.
- **How long a refresh token lasts is written down**, and is what it was: 14 days. An application with a secret gets 14
  new days with every refresh; one without a secret gets 14 days from the sign-in, however often it refreshes
  ([refresh tokens](docs/integrating-a-client.md#refresh-tokens)).

### Fixed

- **The request log no longer has the secrets of an address that no route answers.** The log hides tokens, e-mail
  addresses and codes in the addresses of requests, but the line for an address pforte does not know ("Route … not
  found") had it as it came: the token of an activation link that was mistyped or cut off, for example. That line now
  hides the same things as every other ([logs](docs/security.md#logs)).
- **A wait of one second reads "1 second", and a long one is said in minutes.** The two texts that say how long to wait
  for another code wrote a number of seconds in front of the word "seconds": "in 1 seconds", "1 Sekunden", "1
  secondes". And where the limit of codes per hour was reached for a phone number, the page said "Please wait 3540
  seconds". They now state the wait in words, as the other texts do since 0.3.2: in seconds below a minute, with a
  singular, and in minutes from there on. In the administration, the time an import took is written as the language
  writes a number ("1,5 Sekunden" in German), and the two messages of the admin API that name a wait say "1 second".
  **If you replaced `code.cooldown` or `phone.wait` in your `locales` folder, nothing needs doing:** a text with
  `{seconds}` loads and reads as before. To get the new wording, use `{wait}` in it. The words are two new texts,
  `duration.in.second.one` and `duration.in.second.other`; a language you added needs them once a text of it uses
  `{wait}` there, and shows the time in English until then ([texts that state a
  time](docs/branding-and-languages.md#texts-that-state-a-time), [#117](https://github.com/progwise/pforte/issues/117)).

## 0.3.2 (2026-11-19)

**Before you update:** nothing to do. This release has no migration and changes no setting; one setting is new and
optional (`ACTIVATION_LINK_DAYS`). The admin API and what applications receive are as they were, with one detail: an
empty `clientUri` is now answered as `null`. Two things show without your doing:

- **The pages are dark on a device that is set to dark**, also with your own colours and logo. Look at your sign-in
  page on such a device after the update. `"dark": false` in `brand.json` keeps them light for everybody.
- **The sign-out pages come in the language of the application or of the person**, no longer in the browser's alone.

`brand.json` has two new entries, `logoSmall` and `dark`. pforte 0.3.1 and earlier refuse a folder that has them, so
add them after the update, not before. There are new texts for an installation with a `locales` folder; the entries
below name them.

### Added

- **How long an activation link works is a setting.** It was seven days and could not be changed. `ACTIVATION_LINK_DAYS`
  takes a number of days from 1 to 30; without it the seven days stay, so nothing needs doing. It applies to every
  activation link: the one an administrator or an application sends, the one a person asks for themselves, and the
  one of the first administrator. The mail states the time that applies. A change applies to links sent from then on
  ([configuration](docs/configuration.md)).
- **A second, small logo for the narrow places: `logoSmall` in `brand.json`.** A branding folder had one `logo` for the
  card of the sign-in pages, for the bar and for the tab of the browser. A wide wordmark is right on the card, but in
  the one-line bar it is a thin strip that still takes a third of the width, and in the tab it cannot be read. With
  `logoSmall` (a signet, or a signet with a short label; the file types and the size limit of `logo`) the one-line bar
  and the tab of the browser show the small logo, and the cards and the wide bar keep the `logo`. The browser loads
  the one it shows, without script. **Without a `logoSmall` nothing changes.** One thing to know: `brand.json`
  refuses entries it does not know, so a folder with `logoSmall` stops pforte 0.3.1 and earlier at the start. Add the
  entry after the update, not before
  ([branding](docs/branding-and-languages.md#branding-brandjson), [#93](https://github.com/progwise/pforte/issues/93)).
- **The pages come dark as well as light.** They were light on every device and for every application. Which of the
  two a person sees is now decided by the application they come from, else by the device:
  - **An application says whether it is dark or light** with `color_scheme=dark` or `color_scheme=light` in the query
    of the authorization request, the end-session request or a link to the account pages. pforte's pages then look
    like it and keep that look in this browser until a request says something else, so no page has to pass the
    parameter on. It is kept in the new cookie `pforte_color_scheme` (one of the two words, 400 days);
    `color_scheme=auto` removes it. **An application that is light or dark by its own choice should send the
    parameter with every authorization request**: one that says nothing gets what the last application asked for.
  - **Where no application ever said anything, the pages follow the device** (`prefers-color-scheme`).
  - **The dark colours are calculated** from the colours of the installation: pforte's own dark page, card, text,
    hints, lines and error messages, and the installation's `primary` and `link`, kept where they read on dark and
    else lightened in their own hue until they do. `brand.json` has a new entry `dark`: `dark.colors` replaces single
    calculated colours, and startup warns about dark colours that are hard to read.
  - **A logo sits on a light tile on a dark page**, in the installation's light `surface` colour, because it was
    drawn for a light page; `"logoTile": false` in `dark` shows it as it is. There is one logo file for both.

  **Who sees a change without doing anything: every installation, on a device that is set to dark**, also one with
  its own colours and logo. Look at your sign-in page on such a device after the update. **To stay light for
  everybody, as before, add `"dark": false` to `brand.json`.** One thing to know: `brand.json` refuses entries it
  does not know, so a folder with `dark` stops pforte 0.3.1 and earlier at the start; add the entry after the update,
  not before. The pages still run no script for this and load nothing from other sites, and no text is new. The
  example application takes `COLOR_SCHEME` to try the parameter
  ([light and dark](docs/branding-and-languages.md#light-and-dark),
  [for applications](docs/integrating-a-client.md#light-or-dark), [#94](https://github.com/progwise/pforte/issues/94)).
- **A sample branding folder, and branding in the Swarm example.** `examples/branding` is a small folder to start from
  or to try things with: a made-up company with a wordmark, a small logo, its colours and two footer links. The
  [Swarm example](examples/swarm/README.md#your-own-name-logo-and-colours) could not carry a branding folder at all;
  with `BRANDING_DIR` in its `.env`, `deploy.sh` now copies the folder from the machine you deploy from to the node
  and mounts it into pforte. A changed folder restarts pforte with the next deploy, an unchanged one does not.
  An installation that uses the example without `BRANDING_DIR` is deployed as before.
- **The example application is a place to try pforte from, also on a phone.** Its page has two switches for what
  it tells pforte (light or dark, and the language) and a button for each thing to try, with a line on what to look
  at: signing in and out, the account pages, the administration, the page to set or reset the password. Nothing has
  to be typed into the address bar ([example application](examples/relying-party/README.md#things-to-try)).

### Fixed

- **An empty start address is no start address.** The admin API took `"clientUri": ""` and stored it as it was, so
  the client had a start address for everything that only asks whether there is one. With the way on after a link
  sent without an application (below) that would matter: next to one application that really has a start address
  there seemed to be two, and the page got no button. An empty `clientUri` or `backchannelLogoutUri` is now stored
  as none (`null`), at the creation of a client and at a change, and a record that already holds an empty start
  address does not count. **Nothing needs doing** ([#106](https://github.com/progwise/pforte/issues/106)).
- **The sign-out pages speak the language of the application and of the person.** The question "Sign out
  completely?" and the page after it followed the browser's language alone: a person who used an application in
  German on a phone set to English got them in English. They now choose their language as the sign-in pages do:
  `ui_locales` of the end-session request, else the language of the person who is signed in or whom the
  `id_token_hint` names, else the browser's, else `DEFAULT_LANGUAGE`. The page after the question is in the language
  of the question, also where it is the "signed out" page of the account pages or of the administration. **Every
  application gets the person's language without a change; one that has a language setting of its own should send
  `ui_locales` with the end-session request, as with the authorization request.** One thing to know: a person whose
  language was never set has `en`, so their sign-out pages are now English whatever the browser says, as the code
  page of their sign-in already is. New: the cookie `pforte_logout_language`, which carries the language from the
  question to the page after it for at most ten minutes. The example application takes `UI_LOCALES` to try the
  parameter ([which language is used](docs/branding-and-languages.md#which-language-is-used),
  [signing out](docs/integrating-a-client.md#signing-out), [#90](https://github.com/progwise/pforte/issues/90)).
- **An activation link sent from the administration ends with a way to the application.** A person who got their
  link from an administrator chose a password and ended on a page that said to sign in "from the application you
  came from", with nothing to press: the administration passed an application on only for an administrator. Three
  things changed:
  - **The administrator chooses.** The page that sends an activation link, and the one that resets a password, offer
    the applications that have a start address. With exactly one it is chosen already. The mail names the
    application and the last page has the button that leads on to it.
  - **A link that names no application falls back to the only one.** Where exactly one application has a start
    address, the last page of an activation and of a password reset leads on to it, whoever asked for the link. The
    administration and the account pages do not count. With none or several there is no button, and the page says
    "You can sign in now" and no longer speaks of an application the person came from.
  - **A link that was used or has expired leads on as well.** Its page said "Ask your administration for a new one"
    and had nothing to press. It now leads to "Set or reset your password", where the person asks for a new link
    themselves. The new link keeps the application of the one it replaces. With `SELF_SERVICE_ACTIVATION=false` the
    page stays as it was.

  **Nothing needs doing.** To have the button, give your application a start address. New texts, for an
  installation with a `locales` folder: `activate.doneNoApplication`, `phone.doneNoApplication` and
  `activate.invalidSelf` on the pages, and `manage.confirm.application`, `manage.confirm.application.none`,
  `manage.confirm.activate.application` and `manage.confirm.resetPassword.application` in the administration. An
  installation that replaced `activate.done`, `phone.done` or `activate.invalid` sees the built-in text of the new
  one in the cases above until it replaces that too
  ([the administration](docs/administration.md#users),
  [activation](docs/syncing-users.md#a-new-person-must-be-activated), [#91](https://github.com/progwise/pforte/issues/91)).
- **The bar of the account pages and of the administration is one line on a phone held sideways too.** The one-line
  bar, with the sections as a menu that opens, ended at 640 pixels. A phone held sideways and a tablet held upright are
  wider, so they got the bar of a desk, which wrapped into three rows there and took half of a low screen. The bar is
  now one line up to 1,200 pixels, the width from which the sections fit side by side. The button to sign out has
  moved into the opened menu, as its last entry below "Signed in as …", so the closed menu has the room to name the
  current page. On a wider screen the bar is as before, with a little room above and below, so that a logo no longer
  touches the edge where the bar does wrap. The lists and tables keep their own widths: they are stacked below 640
  pixels only. **Nothing needs doing, and no text is new.** An installation sees no other change than the wider reach
  of the one-line bar ([account pages](docs/account.md), [#93](https://github.com/progwise/pforte/issues/93)).
- **The activation mail says "7 days", not "168 hours".** The two activation mails stated how long the link is valid as
  a number of hours. They now say it as a person would, in English, German, French and Hungarian: "7 days", "7 Tage",
  "7 jours", "7 napig". The same wording, with a singular, is used wherever pforte states a time in a sentence: the
  pages that say "not now" said "in 1 minutes" for a wait of a minute and now say "in 1 minute", and the "10 minutes"
  a code is valid for (on the code page and in the notice after asking for a reset) is taken from the time that
  actually applies and no longer written into each text. **If you replaced texts in your `locales` folder, nothing
  needs doing:** a text with `{hours}` or `{minutes}` loads and reads as before. To get the new wording in a text of
  yours, use `{validity}` (in `mail.activation.text`, `mail.activationFor.text`, `code.sentEmail`, `code.sentSms`,
  `reset.sent`) or `{wait}` (in `limit.text`, `code.tooMany`, `account.password.wait`). The words for it are eight new
  texts: `duration.for.minute.one`, `duration.for.minute.other`, `duration.for.hour.one`, `duration.for.hour.other`,
  `duration.for.day.one`, `duration.for.day.other`, `duration.in.minute.one` and `duration.in.minute.other`. **If you
  added a language**, add them once a text of that language uses `{validity}` or `{wait}`; until then they are not
  shown, and without them the time appears in English ([texts that state a
  time](docs/branding-and-languages.md#texts-that-state-a-time), [#92](https://github.com/progwise/pforte/issues/92)).

## 0.3.1 (2026-11-18)

**Before you update:** nothing to do. This release has no migration, no new or changed setting, no change to the admin
API or to what applications receive, and no new texts for a `locales` folder. It changes pages only: the account pages
on a phone, and the pages where a person chooses a password. One thing shows without your doing: **with a branding
folder that has a `logo`, that logo is now also the icon of the browser tab.**

### Added

- **pforte has a signet:** an arched doorway with a keyhole, which is also a person standing in it. Every page now has an
  icon in the browser tab, and an installation without branding shows the signet above its pages. **If you have a
  branding folder:** with a `logo`, that logo is now the icon of the browser tab as well; with a `name` and no logo, the
  name stays above the pages and the tab shows the signet in the colours of your main button. The documentation site
  carries the signet too.

### Changed

- **The account pages fit a phone.** On a screen narrower than 640 pixels the bar took a third of the first screen: the
  logo, three rows of menu, then the name and the button to sign out. Now it is one line: the logo, the sections as a
  menu that opens and names the current page, and the button to sign out; who is signed in is said in the opened menu.
  The lists of browsers, devices, sign-ins and passkeys show one entry below the other there, each value named, so the
  button that forgets a device or removes a passkey no longer sits beside the screen. No script is needed for it. On a
  wide screen the pages are as before. The administration gets the same bar on a narrow screen and is otherwise
  unchanged ([the account pages](docs/account.md), [#83](https://github.com/progwise/pforte/issues/83)).
- **The account pages name a browser as a person knows it.** The remembered devices and the recent sign-ins showed
  the line a browser sends about itself (`Mozilla/5.0 (iPhone; CPU iPhone OS …`). They now say "Safari, iPhone", as the
  list of passkeys already did. A browser that pforte cannot name is still shown by its own line. The administration
  and the audit log keep the full line.

### Fixed

- **Password managers save a new password under the e-mail address.** After a password reset a password manager (Apple
  Passwords, Bitwarden and others) saved the new password under the code as the user name, and after an activation
  under no user name, so the next sign-in offered an entry that could not work. The pages where a person chooses a
  password now show the e-mail address of the account in a read-only field directly above the new password, marked as
  the user name: on the reset page below the code, on the activation page as the first field. Nothing else changes: an
  activation still goes by its link alone, whatever the page posts. **An entry that was saved before, under a code,
  stays wrong until the person corrects or deletes it in their password manager**
  ([#82](https://github.com/progwise/pforte/issues/82)).

## 0.3.0 (2026-11-17)

**Before you update:** back up the database. This release has five migrations (the tables for passkeys, and a counter on
every user that ends a sign-in under way with the person's sessions); run them with `pforte migrate`, or let
`MIGRATE_ON_START` do it. These changes can affect what you already run, and each is described below:

- **Passkeys** are on for everybody and are bound to the host in `ISSUER`: do not change that host afterwards. A sign-in
  with one has the `amr` `["pop", "mfa"]`, which matters to an application that expects `pwd` there.
- **An application with a back-channel logout address** now also receives a logout token when an administrator ends a
  person's sessions, and when a password reset is completed.
- **Two e-mails are new and cannot be turned off:** one after a password was changed, one for every new passkey.
- **A person whose phone number is not confirmed is asked at their next sign-in**, where this pforte sends SMS.
- **A second built-in client, `pforte-account-ui`,** appears in the list of clients, for the account pages at `/account`.
- **The admin API** answers `GET /admin/users/{id}/sessions` with the new fields `amr` and `staysSignedIn`, which a
  client that checks answers against the OpenAPI document of 0.2.0 rejects.
- **If you replaced texts or added a language** in your `locales` folder, add the new texts named below, or they appear
  as built in.

### Added

- **Activation can remember the device.** The page where a person chooses their first password has the box "Remember this
  device for 90 days", as the code page has. With it ticked, the first sign-in in that browser asks for the password only:
  no second mail with a code right after the activation link, which had already shown that the person reads that mailbox.
  The box starts ticked or unticked by `REMEMBER_DEVICE_DEFAULT`; without it nothing is remembered. The device is listed in
  the administration and can be forgotten there, and an application that asks for `urn:pforte:acr:mfa` still gets the code.
  The token waits in a new cookie, `pforte_device_new`, until the next sign-in in that browser moves it to the others
  ([#44](https://github.com/progwise/pforte/issues/44)).
- **Account pages.** Every person who has an account can open `/account`, see how they are signed in and protect
  themselves. *Overview*: name, e-mail address, mobile phone (mostly hidden) and language, read-only, because the back
  office owns these details. *Signed in*: the browsers and applications, and "sign out everywhere". *Devices*: the
  remembered devices, forget one or all. *Sign-ins*: the last ten sign-ins and failed attempts. *Password*: starts the
  existing reset with a code, so there is no password field. The pages sign in at pforte like any application, always
  with a code, and come in English, German, French and Hungarian. A change needs a sign-in that is at most five minutes
  old and is recorded with the person as the actor and `self: true`. A person only ever sees themselves: no address of
  the pages carries an id, and a session ends with the sign-in it came from, so in every browser when the person is
  locked, signed out everywhere or gets a new password. Nothing in pforte links to the pages; link to them from your
  application. **After the update the list of clients shows a second built-in client, `pforte-account-ui`.** If you
  registered a client under that ID yourself, it is not touched and the pages stay off until you have moved it to another
  ID; the log says so at every start
  ([the account pages](docs/account.md), [#18](https://github.com/progwise/pforte/issues/18)).
- **Passkeys.** A person can sign in with the check their device has anyway (face, finger or the device's PIN) instead
  of password and code: one step, through the autofill of the e-mail field or the button *Sign in with a passkey*.
  Password and code stay as the way in on a device without a passkey. A passkey is offered after a sign-in with a code
  and at the end of an activation, on devices that can make one ("Not now" is remembered in that browser for 90 days),
  and is added and removed on the account pages. Every new passkey is announced to the person by e-mail. An
  administrator sees and removes them on the person's page and with `GET /admin/users/{id}/passkeys` and
  `DELETE /admin/users/{id}/passkeys/{passkeyId}`; locking or deactivating a person refuses their passkeys too, while a
  password reset and "sign out everywhere" leave them alone. What to know before you update:
  - **A passkey is bound to the host in `ISSUER`. If that host changes later, every passkey stops working.**
  - **Applications receive a new `amr`:** a sign-in with a passkey has `acr` `urn:pforte:acr:mfa` and `amr`
    `["pop", "mfa"]`. An application that checks `acr` needs no change; one that expects `amr` to contain `pwd` does.
  - **pforte's pages now run one script**, on the pages that deal with passkeys, the login page among them: one file
    served by pforte, allowed in those pages' policy by its exact address, making no requests. Every other page keeps
    the policy without script, and every page works with the script blocked.
  - **Everybody sees the passkey button and, once per browser, the offer.** There is no setting that turns passkeys off.
  - **The answer of `GET /admin/users/{id}/sessions` has a new field `amr`** in each session. A client that checks
    answers against the OpenAPI document of 0.2.0 rejects it, as with `staysSignedIn` below.
  - New audit events `login.passkey_failed`, `user.passkey.add`, `user.passkey.remove`, and `method: passkey` on
    `login.succeeded`; a new rate limit of 30 refused passkeys per address in 15 minutes; new cookies
    `pforte_passkey_step`, `pforte_activation_passkey` and `pforte_passkey_offer`; new tables `passkeys`,
    `passkey_challenges` and `passkey_offers`.
  - Try passkeys on the devices your people use before you announce them: pforte's tests use a device in software.

  ([passkeys](docs/passkeys.md), [security measures](docs/security.md#passkeys),
  [#45](https://github.com/progwise/pforte/issues/45)).
- **An example for Docker Swarm.** `examples/swarm` runs pforte and Postgres as a stack behind caddy-docker-proxy, with
  the secrets as swarm secrets and a deploy script that runs from your own machine. Codes by SMS are an option of it,
  with the provider's credentials as a secret too. It can also build and run a
  checkout that is not released, and deploy the example application next to pforte, for a test instance
  ([pforte on a Docker Swarm](examples/swarm/README.md)). The example application got an image, a `BASE_URL` setting
  for running behind a proxy, and a web manifest, so a phone can put it on its home screen.
- **Applications are told when somebody else ends a person's sessions** (back-channel logout). Until now a client with a
  back-channel logout address got a logout token only when the person signed out at pforte. Now it also gets one when an
  administrator locks, deactivates or deletes the person, signs them out everywhere or starts a password reset, and when the
  person completes a password reset, so "locking a person ends their session in the application" holds without waiting for
  the next token refresh. The token goes to every application the person has a session with or still holds tokens for. It
  is sent after the change is saved, three attempts within about ten seconds, and never holds up or fails the action. The
  audit event of the action says how many applications are to be told (`clientsToNotify`); one that pforte gave up on gets
  the new event `user.sessions.notify_failed`. **If your application has a back-channel logout address, it now receives
  tokens on these occasions**; a client registered without `backchannelLogoutSessionRequired` gets a token without `sid`, which
  means all sessions of the person ([#27](https://github.com/progwise/pforte/issues/27)).
- **A changed password is announced by e-mail.** After a password reset the person gets a mail that says their password was
  changed, with the page where they choose another one and the request to tell their administration if it was not them. Until
  now a reset that somebody else did showed only when the old password stopped working. The mail is always an e-mail, also
  when the reset code went by SMS; it is not sent for a first password, and it cannot be turned off. **After the update
  every installation sends it.** To reword it, replace `mail.passwordChanged.subject` and `mail.passwordChanged.text` in
  your `locales` folder ([#51](https://github.com/progwise/pforte/issues/51)).
- **The audit log says when a device was remembered**: `deviceRemembered: true` on `user.activate.complete` (by an activation)
  and on `login.succeeded` (with a code). Until now remembering a device left no trace in the log.
- **A phone number can be confirmed later, on the account pages.** Codes go by SMS only to a number its owner has
  confirmed, and the only place to do that was the step right after choosing the first password. Whoever skipped it,
  got a number afterwards (the first administrator, a later import or sync) or had it changed by the back office
  received every code by e-mail, with no way to change that. Now the overview of `/account` says "Not confirmed, so your
  sign-in codes come by e-mail" next to such a number and has the button "Confirm with a code by SMS": pforte sends a
  code to the stored number, the person enters it, and the next sign-in code comes by SMS. The button is there only
  when this pforte sends SMS. Sending the code needs a sign-in that is at most five minutes old and counts against the
  limits on asking for codes. A confirmation is recorded as `user.phone.confirm` with `self: true`, now also at the
  step after an activation. A code confirms the number it was sent to and no other: when an administrator changes
  the number, the code that is on its way is ended, and the page offers to send one to the new number. The new texts
  are `account.profile.phoneUnconfirmed`, `account.phone.send`, `account.phone.intro`, `account.phone.introSend` and
  `account.phone.unavailable`; **if you added a language in your `locales` folder**, add them there, or they appear in
  English ([the account pages](docs/account.md#what-a-person-can-do), [SMS](docs/sms.md#phone-numbers)).
- **A sign-in asks for a phone number that is not confirmed.** When the back office entered or changed a person's
  number, nothing told the person, and their codes came by e-mail until they found the account pages by themselves. Now
  the next sign-in asks: after the password and the code, with a remembered device or with a passkey, one page says
  that the number is not confirmed, with the buttons "Confirm with a code by SMS" and "Not now". No SMS goes out before
  the person asks for it. With the code the number is confirmed and the sign-in goes on; with "Not now" it goes on as
  well, and that browser is not asked again for 30 days unless the number changes. Skipping the step at the end of an
  activation counts as the same answer. The page comes before the offer of a passkey, only where this pforte sends
  SMS, and never without a sign-in page. The sign-in is complete before it is shown and waits at pforte as it does
  behind the offer of a passkey, so it ends with the person's sessions. A limit on codes from the person's network
  address is said on the page itself, where "Not now" still leads on. **Every application gets this without a
  change.** New: the cookie `pforte_phone_later`, the texts `phone.signIn` and `phone.later` (**add them if you
  replaced texts in your `locales` folder or added a language**, or they appear as built in), and `login.code_sent`
  with `purpose: activation` for a code sent at a sign-in ([phone numbers](docs/sms.md#phone-numbers)).
- **An application can let a person confirm their phone number in its own pages.** For applications whose people never
  see pforte's account pages: `POST /admin/users/{id}/send-phone-code` has pforte send the code by SMS to the stored
  number, `POST /admin/users/{id}/confirm-phone` checks the code the person typed into the application and confirms the
  number. pforte sends and checks; the application only shows the field. Both are open to the scopes `directory` and
  `admin`, follow the limits of every code (one a minute and five an hour per person, five attempts per code), and are
  recorded with the client as the actor (`user.phone.confirm.request`, `user.phone.confirm`)
  ([confirming a number in your own application](docs/sms.md#confirming-a-number-in-your-own-application)).

### Fixed

- **A sign-in that is under way ends with the person's sessions.** Somebody who had typed the password and was at the
  code step could finish that sign-in after "sign out everywhere", after a lock that was lifted again, and after a
  password reset, that is with the password that had just been replaced. Now the step between password and code is
  over when the person's sessions are ended: the code leads back to the login page and is recorded as
  `login.code_failed` with `reason: sessions_ended`. A person who is in the middle of signing in at that moment starts
  again. The update adds the column `users.session_epoch`
  ([security measures](docs/security.md#a-sign-in-under-way-ends-with-the-persons-sessions)).
- **"Applications that stay signed in" lists only those that do.** A person's page in the administration listed every
  application the person had signed in to, also one that is signed in only as long as its browser session lasts. Now the
  table has the applications that hold a refresh token, such as an app on a phone, as the account pages show them; the
  others are in the table of browsers. `GET /admin/users/{id}/sessions` still returns every grant and says which is which
  with the new field `staysSignedIn`. **If your client of the admin API checks answers against the OpenAPI document of
  0.2.0, it rejects this one**: that document allows no other fields in a grant. Use the document of this version. A
  client that ignores fields it does not know needs no change ([#60](https://github.com/progwise/pforte/issues/60)).
- **The question at sign-out says what the answers do.** An application that signs a person out has ended its own
  session before pforte asks anything, and loses its refresh tokens whatever the answer is. The page asked "Sign out?"
  all the same and offered "No, stay signed in", after which the person was signed out of the application. Now it says
  that the application is being left and asks whether to sign out completely: "Yes, sign me out" ends the sign-in at
  pforte too, "No, only leave *application*" keeps it, so pforte can reuse it for the next sign-in. Nothing about what the
  answers do has changed. When there is no address to go back to, the page after a "no" says "You are still signed in"
  instead of "You are signed out". The new texts are `logout.titleFrom`, `logout.textFrom`, `logout.noFrom`,
  `logout.keptTitle` and `logout.kept`; **if you replaced `logout.text` or `logout.no` in your `locales` folder, or added
  a language**, add them there, or they appear as built in, in English for a language of your own
  ([signing out](docs/integrating-a-client.md#signing-out)).
- **The administration offers a way on to somebody who is not an administrator.** The page "Not an administrator" had no
  button, and opening `/manage` again led straight back to it, because the browser was still signed in at pforte as that
  person. An administrator who met it, on a shared computer or after signing in to an application with another account,
  had to know the address that signs out. Now the page has the button "Sign in with a different account": it asks for
  password and code although the browser is signed in, and when another person signs in, the first is signed out of
  pforte. The new text is `manage.notAdmin.other` ([the administration](docs/administration.md#who-can-use-it)).
- **`prompt=login` takes another person.** When an application asked for a new sign-in with `prompt=login` and somebody
  else than the person signed in to pforte entered their password, the sign-in ended on the page "Something went wrong"
  (`interaction session not found`): pforte signed the first person out, as it should, and removed the sign-in under way
  together with their tokens. Now the first person is signed out and loses their tokens as before, and the second arrives
  at the application.
- **The way back to the administration after choosing a password.** The first administrator chose their password from
  the activation link and was left on "Your account is active. You can now sign in from the application you came from",
  with no link to the administration; the same after a password reset that began with "Forgot your password?" on the
  sign-in page of the administration or of the account pages. The built-in clients `pforte-admin-ui` and
  `pforte-account-ui` now have a start address, `/manage` and `/account` of your pforte address, so those pages end with
  the button "Continue to Administration" or "Continue to Account", as they do for an application that has one. The
  button is a link: it carries no code or token, and the administration asks for password and code as always. The mail
  to the first administrator (`BOOTSTRAP_ADMIN_EMAIL`) now says that the account is for the administration. The list of
  clients and `GET /admin/clients` show the start address of the two built-in clients
  ([the first administrator](docs/administration.md#the-first-administrator)).
- **The way to the administration for every new administrator.** Only the first administrator got the button
  "Continue to Administration" after choosing a password. An administrator who was created later and sent the activation
  link from the administration ended on "You can now sign in from the application you came from", with no application
  to go back to. Now the administration says where it invites an administrator to: the mail names the administration,
  and the page after choosing the password has the button. Somebody without the admin right is invited as before,
  without an application. An activation through the API is unchanged; pass `clientId: "pforte-admin-ui"` there for
  the same ([the first administrator](docs/administration.md#the-first-administrator)).
- **A password reset from the mail leads on to the application.** The page after choosing a new password has the
  button "Continue to …" when it knows the application, and it knew it only in the browser that had asked on that
  application's sign-in page. The link in the mail with the code did not carry it, so a reset that an administrator
  started, or one finished on another device, ended on "Sign in again from your application" alone. Now the link
  carries the client. The administration names itself when it resets the password of an administrator, who then gets
  "Continue to Administration"; for everybody else it names nothing, as before. `POST /admin/users/{id}/reset-password`
  takes an optional `clientId` (a registered client; an unknown one is a 400), as `activate` does, and "Forgot your
  password?" puts the application it was opened from into the mail's link. Only the address registered for the
  client is ever linked ([activating people](docs/syncing-users.md#a-new-person-must-be-activated)).
- **The examples wait for the Postgres that pforte connects to.** On its first start, with an empty data folder,
  Postgres runs a server for its own set-up that answers on the socket only, and shuts it down before the real one
  starts. The health check of the database in `examples/production` and `examples/swarm` asked over the socket, so it
  could call the database healthy too early: with Docker Compose pforte was then started while there was no server,
  failed and was started again. The check now asks over the network (`pg_isready -h 127.0.0.1`). An installation that
  runs has its data and is not affected; take the line over if you want your copy of the example to match.

## 0.2.0 (2026-10-23)

**Before you update:** back up the database. This release has one migration (it adds the client start address and the application of an
invitation); run it with `pforte migrate`, or let `MIGRATE_ON_START` do it. Two changes can affect what you already run:
**CORS** (below) now blocks a browser application whose page is not on the origin of one of its registered redirect URIs, and
**self-service activation** is on by default, so people who were created but never activated can now ask for their link
(`SELF_SERVICE_ACTIVATION=false` turns that off).

### Added

- **A person without a password can ask for their activation link.** On the page *Set or reset your password* (from "Forgot your
  password?"), an address that belongs to a user who was created but never activated gets a new activation link instead of nothing.
  The answer is the same for every address, the limits are those of the reset request, and the audit log has a new event,
  `user.activation.request`. When the person came from an application's sign-in page, the mail names that application and the
  page after choosing a password has the button to it. Set `SELF_SERVICE_ACTIVATION=false` to switch it off
  ([#26](https://github.com/progwise/pforte/issues/26)).
- **Continue to the application.** A client has an optional start address (`clientUri`, settable in the administration and the
  Admin API). `POST /admin/users/{id}/activate` accepts an optional `clientId`: the e-mail then names the application, and the
  page after choosing a password (also after confirming the phone number) has a button to its start address. A password reset
  that began on the sign-in page of an application ends with the same button. Needs a database migration (`pforte migrate`, or MIGRATE_ON_START)
  ([#28](https://github.com/progwise/pforte/issues/28)).

### Changed

- **A back-channel logout address may be http on a private network when `OUTBOUND_ALLOW_PRIVATE_ADDRESSES=true`**: a private or
  link-local IP address, `host.docker.internal`, or a name without dots such as a Compose service. Without the setting nothing
  changes (https, or http for localhost). This makes back-channel logout testable with pforte in a container and the application
  beside it ([#32](https://github.com/progwise/pforte/issues/32)).
- **`BOOTSTRAP_ADMIN_EMAIL`**: the error for an address like `admin@localhost` says that a domain such as `you@example.com` is
  expected, and the configuration reference says so too. The admin API has always required a domain with a dot, so the rule is
  unchanged ([#33](https://github.com/progwise/pforte/issues/33)).
- **Cross-origin requests (CORS) are limited to registered applications.** Until now pforte repeated whatever origin a page
  asked about on its discovery, keys, token and userinfo endpoints. Now discovery and keys answer `*`; the token and userinfo
  endpoints answer only the origin of a redirect URI of the client (and a preflight request only an origin of any registered
  client); everything else sends no CORS headers. A browser application whose page is not on the origin of one of its
  redirect URIs is now blocked: register its callback on the page's origin
  ([#25](https://github.com/progwise/pforte/issues/25)).

## 0.1.0 (2026-10-21)

The first release.

### Added

- **OpenID Connect provider**: authorization code flow with PKCE, refresh tokens with rotation, discovery, JWKS, userinfo,
  RP-initiated and back-channel logout, claims in the ID token. Run against the OpenID conformance suite (Basic OP plan)
  without failures; certification has not been applied for ([docs/conformance.md](docs/conformance.md)).
- **Sign-in**: e-mail and password, a second factor by a code sent by e-mail or SMS (any provider with an HTTP API, see
  [docs/sms.md](docs/sms.md)), "remember this device", activation links for new users and password reset.
- **Admin API** for users, claims, claim types, clients, sessions and devices, with an OpenAPI document and an audit log of
  every change.
- **Administration** at `/manage`, in English and German: users (search, create, edit, lock, deactivate, delete, reset a
  password, end sessions, revoke devices), clients, claim types, the audit log and CSV import. It signs in like any application,
  with the second factor, and everything it does goes through the admin API under the administrator's name
  ([docs/administration.md](docs/administration.md)).
- **CSV import** of users and claims, on the command line (`pforte import`) and on a page of the administration, with a dry run,
  rejected rows with line and reason, and a plan for users who are not in the file ([docs/import.md](docs/import.md)).
- **Security**: rate limits on sign-in and codes, an audit of sign-in events, security headers, a check of where forms come
  from, and a production start that refuses weak secrets ([docs/security.md](docs/security.md),
  [docs/threat-model.md](docs/threat-model.md)).
- **Your own look and languages**: name, logo, colours, fonts and footer links from a folder, and pages, e-mails and SMS in German,
  English, French and Hungarian, with the texts you can replace ([docs/branding-and-languages.md](docs/branding-and-languages.md)).
- **Docker image** `ghcr.io/progwise/pforte` for amd64 and arm64, with the commands `start`, `migrate` and `keys`; database
  migrations are applied at start. A [configuration reference](docs/configuration.md) and a
  [production example](examples/production/README.md) with Docker Compose, Postgres and automatic TLS.
