import React from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/tokens.css';
import './hud.css';
import { HudApp } from './HudApp';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <HudApp />
  </React.StrictMode>
);
