import React from 'react';

const OTTUNE_BUTTONS = [
  { name: 'Ottune Wallet', description: 'Own AI compute.', primary: true },
  { name: 'Ottune Exchange', description: 'Buy and sell compute.' },
  { name: 'Ottune Pay', description: 'Pay for AI services.' },
  { name: 'Ottune Connect', description: 'Connect AI platforms.' },
  { name: 'Ottune SDK', description: 'Power third-party applications.' },
];

export const App: React.FC = () => {
  return (
    <div className="nb-page">
      <header className="nb-header">
        <div className="nb-header-left">
          <button type="button" className="nb-brand-btn" aria-label="Ottune">
            <img className="nb-brand-icon" src="/ottune-logo.png" alt="" />
            <span>Ottune</span>
          </button>
        </div>

        <div className="nb-header-right">
          <button type="button" className="nb-pill-outline">
            Developed by Anonymous
          </button>
        </div>
      </header>

      <main className="nb-main">
        <h1 className="nb-title">Introducing Ottune</h1>

        <div className="nb-card">
          <img className="nb-artwork" src="/ottune-hero.jpg" alt="Ottune" />
        </div>

        <div className="nb-cta-row">
          {OTTUNE_BUTTONS.map((item) => (
            <button
              key={item.name}
              type="button"
              className={item.primary ? 'nb-btn-white' : 'nb-btn-dark'}
              title={item.description}
            >
              {item.name}
            </button>
          ))}
        </div>
      </main>
    </div>
  );
};

export default App;
