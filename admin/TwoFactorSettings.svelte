<script lang="ts">
  import { api } from "./api";
  import { store } from "./store.svelte";
  import { toast } from "./toast.svelte";
  import qrcode from "./qrcode";

  type Status = { enabled: boolean; pending: boolean; recoveryLeft: number };
  let status = $state<Status | null>(null);
  let setup = $state<{ secret: string; otpauth: string } | null>(null); // the secret, shown once, at setup
  let codes = $state<string[] | null>(null); // recovery codes, shown once
  let mode = $state<"view" | "setup" | "off" | "codes">("view");
  let code = $state(""), password = $state(""), error = $state(""), busy = $state(false);

  const load = async () => { try { status = await api.twoFactor(); } catch (e) { error = (e as Error).message; } };
  $effect(() => { load(); });

  // The QR code is the otpauth address drawn as a picture, here in the browser: the secret never leaves it.
  const qr = $derived(setup
    ? (() => { const q = qrcode(0, "M"); q.addData(setup.otpauth); q.make(); return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); })()
    : "");

  const copy = (s: string) => navigator.clipboard.writeText(s).then(() => toast("Copied"), () => {});
  const mine = (totp: boolean) => { if (store.me) store.me = { ...store.me, totp }; };

  async function startSetup() {
    busy = true; error = "";
    try { setup = await api.twoFactorSetup(); mode = "setup"; code = ""; } catch (e) { error = (e as Error).message; }
    busy = false;
  }
  async function enable(ev: SubmitEvent) {
    ev.preventDefault(); busy = true; error = "";
    try {
      codes = (await api.twoFactorEnable(code)).codes;
      setup = null; code = ""; mode = "view"; mine(true);
      await load();
      toast("Two-factor sign-in is on");
    } catch (e) { error = (e as Error).message; }
    busy = false;
  }
  async function prove(ev: SubmitEvent) {
    ev.preventDefault(); busy = true; error = "";
    try {
      const p = { password: password || undefined, code: code || undefined };
      if (mode === "off") { await api.twoFactorDisable(p); mine(false); toast("Two-factor sign-in is off"); }
      else { codes = (await api.twoFactorRecovery(p)).codes; toast("New recovery codes ready"); }
      password = ""; code = ""; mode = "view";
      await load();
    } catch (e) { error = (e as Error).message; }
    busy = false;
  }
  const cancel = () => { setup = null; code = ""; password = ""; error = ""; mode = "view"; };
</script>

<section class="stack">
  <h2>Two-factor sign-in</h2>
  <p class="muted">Signing in asks for your password and then a six-digit code from an authenticator app — Google Authenticator, 1Password, Bitwarden and the like. The code never leaves your device; nothing is emailed or texted.</p>
  <p class="hint" aria-live="polite">{#if error}<span class="error">{error}</span>{/if}</p>

  {#if codes}
    {@const cs = codes}
    <p><strong>Save these recovery codes.</strong> Each works once, in place of a code from your app — if you lose your phone, for instance. This is the only time they are shown.</p>
    <ul class="codes">{#each codes as c}<li><code>{c}</code></li>{/each}</ul>
    <div class="inline">
      <button type="button" onclick={() => copy(cs.join("\n"))}>Copy all</button>
      <button type="button" class="ghost" onclick={() => (codes = null)}>Done</button>
    </div>
  {:else if !status}
    {#if error}
      <p class="muted">Couldn't load two-factor settings. <button type="button" class="link" onclick={() => { error = ""; load(); }}>Try again</button></p>
    {:else}
      <p class="muted" aria-busy="true">Loading…</p>
    {/if}
  {:else if status.enabled}
    <p><strong>Two-factor is on.</strong> {status.recoveryLeft} {status.recoveryLeft === 1 ? "recovery code is" : "recovery codes are"} left.</p>
    {#if mode === "view"}
      <div class="inline">
        <button type="button" class="ghost" onclick={() => (mode = "codes")}>New recovery codes</button>
        <button type="button" class="ghost" onclick={() => (mode = "off")}>Turn off</button>
      </div>
    {:else}
      <form class="stack" onsubmit={prove}>
        <p>{mode === "off"
          ? "Enter a current code from your app (or a recovery code) to turn two-factor off."
          : "Enter a current code from your app (or a recovery code) to get a fresh set of recovery codes."}</p>
        <label>Code <input bind:value={code} autocomplete="one-time-code" required /></label>
        <label>Password (optional) <input type="password" bind:value={password} autocomplete="current-password" /></label>
        <div class="inline">
          <button type="submit" disabled={busy || !code.trim()}>Go on</button>
          <button type="button" class="ghost" onclick={cancel}>Cancel</button>
        </div>
      </form>
    {/if}
  {:else if mode === "setup" && setup}
    {@const s = setup}
    <p>Scan this with your authenticator app, or enter the secret by hand:</p>
    <div class="qr">{@html qr}</div>
    <p class="secret"><code>{s.secret}</code> <button type="button" class="ghost" onclick={() => copy(s.secret)}>Copy</button></p>
    <form class="stack" onsubmit={enable}>
      <label>Code from the app <input bind:value={code} autocomplete="one-time-code" required /></label>
      <div class="inline">
        <button type="submit" disabled={busy || code.trim().length < 6}>Turn on two-factor</button>
        <button type="button" class="ghost" onclick={cancel}>Cancel</button>
      </div>
    </form>
  {:else}
    {#if status.pending}<p class="muted">You started setting this up but didn't finish. The secret is kept but not used until you finish.</p>{/if}
    <button type="button" onclick={startSetup} disabled={busy}>Set up two-factor</button>
  {/if}
</section>

<style>
  .qr { background: #fff; padding: 10px; border-radius: var(--radius); width: fit-content; }
  .qr :global(svg) { display: block; width: 180px; height: 180px; }
  .secret code, .codes code { letter-spacing: .06em; }
  .codes { display: grid; grid-template-columns: repeat(auto-fill, minmax(11rem, 1fr)); gap: .25rem 1rem; list-style: none; padding: 0; margin: 0; }
</style>