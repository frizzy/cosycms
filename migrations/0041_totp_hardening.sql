-- Track the last accepted TOTP 30-second step so a code can't be replayed within the drift window.
alter table users add column totpLastStep integer;
