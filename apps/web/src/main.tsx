import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

type Example = { id: number; name: string };

function App() {
  const [examples, setExamples] = useState<Example[]>([]);
  const [status, setStatus] = useState('Loading examples…');

  useEffect(() => {
    fetch('/api/examples')
      .then(async (response) => {
        if (!response.ok) throw new Error('Examples unavailable');
        const records: Example[] = await response.json();
        setExamples(records);
        setStatus(records.length ? '' : 'No examples yet.');
      })
      .catch(() => setStatus('Examples are unavailable.'));
  }, []);

  return (
    <main>
      <h1>Principle</h1>
      <p role="status">{status}</p>
      {examples.length > 0 && (
        <ul aria-label="Examples">
          {examples.map(({ id, name }) => <li key={id}>{name}</li>)}
        </ul>
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
