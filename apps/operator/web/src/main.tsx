import React from 'react';
import { createRoot } from 'react-dom/client';
import { FirmFeatures } from './FirmFeatures';
import { OperatorPanel } from './OperatorPanel';

const root = document.getElementById('root');
if (!root) throw new Error('Missing panel mount');
createRoot(root).render(location.pathname === '/internal/features' ? <FirmFeatures /> : <OperatorPanel />);
