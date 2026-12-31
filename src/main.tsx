import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import PetApp from './PetApp';
import DeskStudio from './desk/DeskStudio';
import { I18nProvider } from './i18n/translations';
import { installFastTooltips } from './utils/fastTooltip';

const params =
  typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
const isPetMode = params?.get('mode') === 'pet';
const isObsMode = params?.get('obs') === '1' || params?.get('obs') === 'true';
const isLegacyMode = params?.get('legacy') === '1' || params?.get('legacy') === 'true';
const useDeskMode = !isPetMode && !isObsMode && !isLegacyMode;

if (typeof document !== 'undefined') {
  if (isPetMode) {
    document.documentElement.classList.add('pet-transparent-mode');
    document.body.classList.add('pet-transparent-mode');
  }
  if (!useDeskMode) {
    installFastTooltips(document);
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {useDeskMode ? (
      <DeskStudio />
    ) : (
      <I18nProvider>{isPetMode ? <PetApp /> : <App />}</I18nProvider>
    )}
  </StrictMode>
);
