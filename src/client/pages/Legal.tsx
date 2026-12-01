import { Link } from 'react-router-dom';

/** Public contact for privacy questions and account requests. */
export const CONTACT_EMAIL = 'jdp3430@gmail.com';
const UPDATED = 'November 27, 2026';

function Contact() {
  return <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>;
}

export function Privacy() {
  return (
    <section className="page-section legal-page">
      <p className="eyebrow">Last updated {UPDATED}</p>
      <h1>Privacy policy</h1>
      <p className="page-intro">
        Fantasy Player Market (FPM) is a free fantasy football game played with
        virtual money. This page explains what the game stores about you and
        why.
      </p>

      <h2>What we collect</h2>
      <p>When you sign in with Google, Google shares three things with us:</p>
      <ul>
        <li>your Google account ID, which identifies your account,</li>
        <li>your email address, and</li>
        <li>the name on your Google account.</li>
      </ul>
      <p>
        We ask Google only for basic sign-in information (the openid, email and
        profile permissions). We do not receive your Google password, contacts,
        files or any other Google data. We do not store your Google access
        tokens.
      </p>
      <p>We also store what you do in the game:</p>
      <ul>
        <li>the public username you choose,</li>
        <li>
          the competitions you join, your virtual cash, trades, orders and
          holdings,
        </li>
        <li>rankings and portfolio values calculated from those trades, and</li>
        <li>
          records of administrative actions on your account, such as a
          suspension.
        </li>
      </ul>

      <h2>What other players see</h2>
      <p>
        Rankings show your username and your portfolio results. Your email
        address and Google name are never shown to other players. The game
        administrator can see your account details and your game activity in
        order to run the competition.
      </p>

      <h2>Cookies and browser storage</h2>
      <p>
        FPM uses two cookies, both needed for sign-in: one keeps you signed in
        for up to seven days, and a short-lived one protects the sign-in step.
        We store only a one-way hash of your session, never the session itself.
        Your browser also remembers your light or dark mode choice, and briefly
        remembers a trade you have confirmed so it is not sent twice. FPM has no
        advertising or analytics trackers.
      </p>

      <h2>Services we use</h2>
      <ul>
        <li>
          Google handles sign-in. Google's own privacy policy applies to your
          Google account.
        </li>
        <li>
          Cloudflare hosts the site and its database, and its Turnstile check
          protects sign-in from automated abuse. Cloudflare processes request
          information such as your IP address to provide these services.
        </li>
        <li>
          The page font loads from Google Fonts, so your browser contacts
          Google's font servers.
        </li>
      </ul>
      <p>
        Sign-in rate limits store only hashed versions of request addresses. We
        do not sell your information or share it with anyone else, except where
        the law requires it.
      </p>

      <h2>How long we keep it</h2>
      <p>
        We keep your account and game records while the game runs. Trades, cash
        records and published rankings are permanent records of each competition
        and cannot be changed after the fact, which keeps every player's results
        fair and checkable.
      </p>

      <h2>Your choices</h2>
      <p>
        To ask what we hold about you, to correct it, or to close your account,
        email <Contact />. When you close your account, we replace your email
        address, Google name and username with anonymous values. Your past
        trades and rankings stay in the competition's records under that
        anonymous account.
      </p>
      <p>
        You can also remove FPM's access from your Google account settings. That
        stops future sign-ins but does not delete what we already store.
      </p>

      <h2>Children</h2>
      <p>
        FPM is not intended for children under 13, and you need a Google account
        to play.
      </p>

      <h2>Changes</h2>
      <p>
        If this policy changes, we will update the date at the top of this page.
        Questions? Email <Contact />. See also the{' '}
        <Link to="/terms">terms of service</Link>.
      </p>
    </section>
  );
}

export function Terms() {
  return (
    <section className="page-section legal-page">
      <p className="eyebrow">Last updated {UPDATED}</p>
      <h1>Terms of service</h1>
      <p className="page-intro">
        By signing in to Fantasy Player Market (FPM), you agree to these terms.
      </p>

      <h2>A game with virtual money</h2>
      <p>
        FPM is a free game. All cash, prices and portfolio values are virtual.
        They have no real-world value and cannot be bought, sold, withdrawn or
        exchanged. FPM involves no wagering, and there are no real-money
        payouts.
      </p>

      <h2>Your account</h2>
      <ul>
        <li>You sign in with your own Google account and keep it secure.</li>
        <li>Use one account. Do not use more than one to gain an advantage.</li>
        <li>
          Your username must not impersonate anyone or be offensive. The
          administrator may ask you to change it.
        </li>
        <li>
          Do not try to break, overload or get around the game's rules or
          security, or to access other players' accounts.
        </li>
      </ul>

      <h2>How the game runs</h2>
      <p>
        Each league has one competition per season. Prices change weekly from
        player statistics and trading, following the rules on the{' '}
        <Link to="/rules">How it works</Link> page and each competition's rules
        page. The administrator sets each season's settings.
      </p>
      <p>
        Statistics come from public NFL data published by the nflverse project
        and may be corrected after a week ends. Settlement waits until the data
        is complete, and a market stays locked while a game is delayed or
        canceled. Published prices and rankings are final.
      </p>
      <p>
        Rankings can include simulated accounts that the administrator runs to
        fill out the field.
      </p>

      <h2>Suspension</h2>
      <p>
        The administrator may suspend an account that breaks these terms. A
        suspended member can still view their portfolio but cannot trade.
      </p>

      <h2>No affiliation</h2>
      <p>
        FPM is an independent fan project. It is not affiliated with or endorsed
        by the NFL, its teams or its players. Player and team names identify the
        real people and teams whose statistics drive the game.
      </p>

      <h2>No warranty</h2>
      <p>
        FPM is provided as is. It may have errors, be unavailable at times or
        change. We are not liable for any loss from using it, including lost
        game progress, to the extent the law allows.
      </p>

      <h2>Changes and contact</h2>
      <p>
        We may update these terms and will change the date at the top when we
        do. Continuing to play after a change means you accept it. Questions?
        Email <Contact />. See also the{' '}
        <Link to="/privacy">privacy policy</Link>.
      </p>
    </section>
  );
}
