import Link from 'next/link';

const OTTUNE_BUTTONS = [
  { name: 'Ottune Wallet', description: 'Own AI compute.', primary: true, href: '/wallet' },
  { name: 'Ottune Exchange', description: 'Buy and sell compute.', href: '/exchange' },
  { name: 'Ottune Pay', description: 'Pay for AI services.', href: '/pay' },
  { name: 'Ottune Connect', description: 'Connect AI platforms.', href: '/connect' },
  { name: 'Ottune SDK', description: 'Power third-party applications.', href: '/developers' },
];

export default function HomePage() {
  return (
    <div className="nb-page">
      <header className="nb-header">
        <div className="nb-header-left">
          <Link href="/" className="nb-brand-btn" aria-label="Ottune">
            <img className="nb-brand-icon" src="/ottune-logo.png" alt="" />
            <span>Ottune</span>
          </Link>
        </div>

        <div className="nb-header-right">
          <Link href="/wallet" className="nb-pill-outline">
            Developed by Anonymous
          </Link>
        </div>
      </header>

      <main className="nb-main">
        <h1 className="nb-title">Introducing Ottune</h1>

        <div className="nb-card">
          <img className="nb-artwork" src="/ottune-hero.jpg" alt="Ottune" />
        </div>

        <div className="nb-cta-row">
          {OTTUNE_BUTTONS.map((item) =>
            item.href ? (
              <Link
                key={item.name}
                href={item.href}
                className={item.primary ? 'nb-btn-white' : 'nb-btn-dark'}
                title={item.description}
              >
                {item.name}
              </Link>
            ) : (
              <button
                key={item.name}
                type="button"
                className={item.primary ? 'nb-btn-white' : 'nb-btn-dark'}
                title={`${item.description} (Coming in a future Ottune release)`}
              >
                {item.name}
              </button>
            ),
          )}
        </div>
      </main>
    </div>
  );
}
