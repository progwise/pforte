# Threat model

What pforte defends against, what it only partly defends against, and what is left to you as the operator. It is
written to be honest: a list that claimed everything would be useless for deciding whether pforte fits.

See also: [security measures](security.md), [rate limits](rate-limiting.md), [the audit log](audit-log.md).

## What is protected

- **Accounts**: passwords and the second factor (codes by e-mail or SMS, remembered devices).
- **Identity data**: the profile and claims of your users, which end up in tokens for applications.
- **The admin API**: whoever holds a client with the `admin` scope controls every account.
- **The signing keys and cookie keys**: they let tokens and cookies be forged.
- **The audit log**: the record of what happened.

## What is trusted

| Who or what | Trusted to |
| --- | --- |
| **You, the operator** and the host pforte runs on | Keep the secrets, the database and the server safe. Anyone with access to these can do anything. |
| **The reverse proxy or tunnel** in front of pforte | Terminate https and report the real client address (`TRUST_PROXY`). |
| **The database** | Be reachable by pforte only. |
| **Your mail and SMS providers** | Deliver codes to the right person. They can read every code they carry. |
| **Registered applications** (clients) | Keep their own secrets and use the redirect addresses they were registered with. |
| **Administrator clients** | Use the `admin` and `directory` scopes responsibly. `admin` is full control. |

## Attackers considered

An anonymous attacker on the internet; someone who has a user's password (a leak elsewhere); a malicious website a user
visits; a registered application that misbehaves; someone who can read pforte's logs or a backup; someone who has stolen an
administrator client's secret. **Not considered:** an attacker who controls the host or the database while pforte runs, or the
operator themselves.

## Threats and what pforte does

**Defended** means a measure stops it as far as it can be stopped. **Partly** means it is made harder or detected. **Not
defended** means pforte cannot do anything about it; the last column says what you can do.

| Threat | | What pforte does, and what remains |
| --- | --- | --- |
| **Guessing passwords** | Defended | Passwords are checked with argon2id. At most 5 wrong passwords per address and IP in 15 minutes, 20 per address, 30 per IP; a held-back address is not even checked. A new password needs 10 characters. There is no check against lists of leaked passwords. |
| **Credential stuffing** (leaked passwords from other sites) | Partly | The limits above slow it down, and a right password alone does not sign in: the code is needed. An attacker who has the right password does learn it is right, and can cause codes to be sent to the user, at most one a minute and five an hour. |
| **A user who is phished** (a fake page relays password and code live) | Partly | A sign-in with a [passkey](passkeys.md) cannot be relayed: the device signs the address of the page it is really on, and pforte refuses an answer made anywhere else. But the password path remains for everybody, also for a person who has a passkey, and a one-time code can be relayed: a fake page that asks for password and code still works on somebody who types them in. With that relayed sign-in the attacker can also add a passkey of their own, which the person is told by e-mail. A remembered device never lowers the check for a client that asks for `urn:pforte:acr:mfa`. Train users to check the address, and to be suspicious of a login page that does not offer their passkey. A password reset done with a relayed code is announced: the person is mailed that their password was changed. |
| **A passkey added by somebody else** (after a relayed sign-in, or at a computer left unlocked within five minutes of a sign-in) | Partly | It needs a sign-in with two factors that is minutes old. The person gets an e-mail for every new passkey, with the browser it was made with and the page where it is removed; an administrator can remove it too. A password reset does not remove it, so after a takeover the passkeys nobody recognises have to be removed as well. An attacker who also reads the mailbox can delete the mail. |
| **A phone number changed by somebody else** (after a relayed sign-in, or at a computer left unlocked within five minutes of a sign-in) | Partly | On [the account pages](account.md) a person can give their account another mobile number, and the codes go there from then on. It needs a sign-in with two factors that is minutes old and a phone that receives the code. The person gets an e-mail for every such change, and can still sign in by asking for the code by e-mail, put their number back and sign out everywhere; an administrator can do it too, and the audit log has the number they had. A password reset does not put the number back. An attacker who also reads the mailbox can delete the mail. Where SMS is not enabled, nobody can change a number. |
| **A lost or stolen device with a passkey** | Defended by the device | The passkey is used only after the device has checked its person (face, finger or PIN), which pforte requires for every sign-in. It is as safe as the device's own lock. The person or an administrator removes the passkey at pforte, and it is refused from then on. |
| **SIM swap, SMS interception** | Not defended | SMS is the weakest channel. A number only receives codes after the user confirmed it. If your users matter enough, do not enable SMS, so codes go by e-mail only. Whoever resets the password with an intercepted SMS code cannot stop the notice of it: that goes to the mailbox. |
| **A compromised mailbox** | Not defended | E-mail codes and the password reset go to the mailbox, so whoever has it can take over the account. A confirmed phone number moves the reset code to SMS. The notice that a password was changed goes to the same mailbox, where this attacker can delete it; it shows the takeover only if the person reads it first. |
| **Somebody at a computer that was left unlocked**, on the account pages | Partly | They see what the pages show. To change anything they need a sign-in with a code that is at most five minutes old, so after that they are asked for the password and a code. A new password also needs a code sent to the mailbox or the phone. Within the five minutes they can sign the person out everywhere and forget devices, which locks nobody out and is recorded. |
| **Finding out who has an account** (enumeration) | Defended | The sign-in answer is the same for unknown and wrong; the same hashing work is done for both. The reset page answers identically and before it looks the account up, so the time says nothing either. Rate limits count every address, existing or not. Not hidden: a right password followed by the code step shows the account exists to the person who knows the password. |
| **Somebody else gets hold of an unused activation link** | Partly | The link is the proof that a person holds the mailbox: whoever opens it first sets the password. The link is 32 random bytes, works once, expires after 7 days (`ACTIVATION_LINK_DAYS`, 30 at most), is stored only as a hash, is sent by e-mail only (the admin API never returns it) and wrong links are limited per IP. The page it opens shows the e-mail address of the account, which the mail it came in gives away as well. The same person can also tick "Remember this device" on that page, so their browser is not asked for a code for 90 days. That opens no door that was closed: they hold the mailbox, so a code would reach them too. What it adds is that the device stays remembered until it expires or an administrator revokes it, which a reset of the password also does. The rightful person notices, because their link no longer works. |
| **Brute-forcing a code** | Defended | Six digits, 10 minutes, 5 attempts per code (the sixth is refused even when right), 30 wrong codes per IP in 15 minutes, one new code a minute and five an hour per user. Codes are stored only as a keyed hash and compared in constant time. |
| **Stealing a session or a remembered-device cookie** | Partly | Cookies are `HttpOnly` and `Secure`; pforte's own are `SameSite=Strict` (`Lax` for [the account pages](account.md), which also check on every request that the sign-in behind the cookie still exists); no script runs on pforte's pages but [the one for passkeys and the one of the list of users](security.md#scripts), and neither reads a cookie. A cookie that was stolen still works: a session until it ends, a remembered device until it expires (90 days) or is revoked. An administrator can end sessions and revoke devices (`end-sessions`, `lock`). |
| **Cross-site request forgery** | Defended | Forms are only accepted from pforte's own pages (`Sec-Fetch-Site`, `Origin`), cookies are `SameSite`, and the provider endpoints follow the standard. |
| **Clickjacking** | Defended | No page can be framed (`frame-ancestors 'none'`, `X-Frame-Options`). |
| **Cross-site scripting** | Defended | Every value is escaped, the pages contain no script and their policy allows none. The exceptions are the pages that deal with passkeys, the login page among them, and the list of users in the administration: each loads [one script](security.md#scripts) from pforte, and its policy allows that file by its exact address and no other, so a script that got into the page some other way still does not run. Neither script makes requests or writes anything into the page. Branding values are checked strictly before they reach the stylesheet, and the logo is served so that it cannot run. |
| **Open redirects, redirect URI tricks** | Defended | Applications register exact redirect addresses (https, or http on localhost; no wildcards, no fragments). Nothing else is accepted. |
| **Stolen authorization codes** | Defended | PKCE with S256 is required for every public client and by default for confidential ones. |
| **Stolen refresh tokens** | Partly | Refresh tokens rotate on every use and a reused one revokes the whole grant, so a stolen one is found when the owner uses theirs. Until then it works. Signing out revokes them. |
| **Host header or link poisoning** | Defended | Links in e-mails (activation, reset) are built from the configured `ISSUER`, never from the request. |
| **Requests to internal addresses** (SSRF) | Defended | The back-channel logout call refuses loopback and private addresses unless you allow them (`OUTBOUND_ALLOW_PRIVATE_ADDRESSES`), at a sign-out and when an administrator ends sessions alike. The SMS address is set by you and must be https. |
| **SQL injection** | Defended | All queries are parameterized. |
| **A stolen administrator client secret** | Partly | Secrets are stored hashed and can be rotated; failed authentications are limited and every change is in the audit log. But a client with the `admin` scope can do everything. Give import jobs only the `directory` scope, keep secrets in a secret store, rotate them. |
| **Reading the database or a backup** | Partly | Passwords, client secrets, codes, activation tokens and device tokens are stored hashed. **Not protected:** the sessions and tokens that pforte has issued are stored as the provider library keeps them, so someone who can read the table can use unexpired tokens. Also keep `COOKIE_KEYS` and `JWKS` out of backups of the database. Protect the database as you protect the keys. |
| **Stolen signing or cookie keys** | Not defended | With the signing key tokens can be forged, with the cookie keys cookies. Keys can be rotated (the first signs, all verify); do so if one leaks. |
| **Secrets in logs** | Defended | The request log hides tokens, e-mail addresses and hints in addresses, and the addresses of pictures. Passwords, codes and tokens are never logged. The development notifier writes codes to the log, but pforte refuses to start in production without real mail. Sign-in events keep an unknown address only as a hash. |
| **Flooding the service** (denial of service) | Not defended | Limits protect the sign-in, but cannot stop a flood of plain requests. Put a CDN or a rate-limiting proxy in front. Every password check costs hashing time, which the limits bound per IP, not in total. |
| **A file that is no picture, or one made to break the reader** (uploaded as a [picture](account.md#a-picture)) | Partly | Only a signed-in person can upload, after a sign-in with two factors that is minutes old, ten times an hour. Only JPEG, PNG and WebP are opened, with limits on file size, pixels and time, and what is served is a new JPEG made from the pixels, never the upload ([a person's picture](security.md#a-persons-picture)). What remains is a fault in the library that decodes those three formats, which runs inside pforte: keep pforte up to date. |
| **A picture that should not be there, or one seen by the wrong people** | Partly | Pictures are served without a sign-in at addresses that cannot be guessed and are not listed. Whoever gets the address from an application has the picture. An administrator can remove a picture, and the audit log says who set it. pforte does not look at what a picture shows, and cannot take back a copy an application or a browser has made. |
| **A malicious update of a dependency** | Partly | Versions are pinned, the lock file is installed as is, new releases wait 14 days before an update is proposed, and CI fails on known vulnerabilities in what ships. A new malicious release that is not yet known is not caught. |
| **A malicious or careless administrator** | Not defended | Every change and sign-in is in the audit log, which cannot be changed through the API. Nothing prevents an administrator from acting. |
| **Weak default settings left in production** | Defended | pforte refuses to start in production with an http issuer, default database passwords, guessable keys, weak signing keys, no mail, or the development clients and users. |

## What you have to do

- Serve pforte over **https** and set **`TRUST_PROXY`** to the number of proxies in front of it. Without it every limit counts
  your proxy as one client.
- Keep **`COOKIE_KEYS`, `JWKS`, `DATABASE_URL`, the SMTP and SMS credentials** in a secret store (`NAME_FILE`), out of the image
  and out of version control.
- **Delete the development seed** (clients `demo-*`, users at `example.com`) or change their secrets. pforte will not start
  in production while they exist.
- Give each administrator client **the smallest scope** that does the job, and **rotate** the secrets from time to time.
- Make the database reachable **only** from pforte, back it up encrypted, and treat a backup like the keys.
- Put a **CDN or rate-limiting proxy** in front if you expect to be attacked.
- **Read the audit log**: many `login.password_failed` from one address, or `login.blocked`, is the sign of an attack.
- Decide on **SMS** knowingly (see above) and keep your mail provider's account protected: it carries the codes.
- Keep pforte **up to date**. Subscribe to its releases; security fixes are announced there.

## Known gaps

Not in pforte today, and worth knowing about: a way to switch off the password for people who have a passkey (which is
what would make their sign-in phishing-resistant), encryption of issued tokens in the database, a notice by e-mail when someone signs in on a new device, limits that adapt to risk, and per-client rate limits.
If one of these matters for you, open an issue.
