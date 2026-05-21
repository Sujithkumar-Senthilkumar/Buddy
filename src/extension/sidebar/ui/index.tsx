/**
 * Buddy Sidebar — React entry point
 *
 * Bootstraps the React app inside the VS Code webview.
 * Built by Vite → dist/sidebar/sidebar.js
 */

import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';

const root = document.getElementById('root');
if (!root) throw new Error('Buddy sidebar: #root element not found');

createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
