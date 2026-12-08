import { CREDIT_NAME } from '../lib/credit';
import { t } from '../lib/i18n';
import { TwitchIcon } from './TwitchIcon';

export function ScorebugCreditWatermark({ visible }: { visible: boolean }) {
  if (!visible) {
    return null;
  }

  return (
    <div className="scorebug-credit-watermark compact-credit" aria-hidden="true">
      <span className="compact-credit-by">{t.creditBy}</span>
      <span className="compact-credit-brand">
        <TwitchIcon />
        <span>{CREDIT_NAME}</span>
      </span>
    </div>
  );
}
