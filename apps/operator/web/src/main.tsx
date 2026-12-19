import React from 'react';
import { createRoot } from 'react-dom/client';
import { OperatorPanel } from './OperatorPanel';

const root = document.getElementById('root');
if (!root) throw new Error('Missing panel mount');
createRoot(root).render(<OperatorPanel />);
