# Two-factor sign-in

Two-factor sign-in adds a second step to signing in: after your password, an app on your phone shows a six-digit code that changes every 30 seconds. Someone with your password alone can't sign in.

## Setting it up

1. Go to **Settings > Security** and press **Set up two-factor**.
2. Scan the code with your authenticator app — Google Authenticator, 1Password, Bitwarden and most others work. Can't scan? The page shows the secret to enter by hand.
3. Type the six-digit code the app shows to finish.

You get ten recovery codes when it's on. **Save them somewhere safe** — each works once, in place of a code from your app, if you lose your phone. They're only shown once.

## Signing in

Sign in with your password as usual, then enter the code from your app. Codes change every 30 seconds; a code from a moment ago or a moment from now also works, so a clock a little off doesn't lock you out. If you sign in with GitHub or Google and have two-factor on, you'll be asked for the code too.

## If you lose your phone

Use a recovery code to sign in, then set two-factor up again in Settings > Security. If you've lost your phone *and* your password, an owner can clear two-factor for you in Settings > People ("Clear two-factor"); your password still works, and you can set it up again after signing in.

## Turning it off

Settings > Security > **Turn off**. You'll be asked for a current code from your app (or a recovery code), so that nobody holding your session or password alone can weaken it.

## Notes

- Everyone can turn two-factor on for themselves, members included; it's your account, your choice.
- Turning it off, or replacing the recovery codes, asks for a current code from your app or a recovery code (never your password alone).
- Resetting a password through an invite link still asks for your two-factor code and signs out existing sessions.
- An owner can clear two-factor for someone else in Settings > People (never their own), which also signs out that person's existing sessions.
- Connected apps never see or change any of this.
- The secret is stored encrypted on the server, and only your account can use it.