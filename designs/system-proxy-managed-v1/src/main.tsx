import { createRoot } from 'react-dom/client';
import '@douyinfe/semi-ui/dist/css/semi.min.css';
import './styles/theme.css';
import App from './App';

// Enforce pure light mode
document.body.removeAttribute('theme-mode');

createRoot(document.getElementById('root')!).render(<App />);
