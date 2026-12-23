import { ActivityIndicator, View } from 'react-native';
import { useShop } from '../lib/useShop';
import { C } from '../theme';
import { Button } from './ui';

/** The foot of a long list (build 118): "Show more", or the wheel while older rows come. */
export function MoreRow({ left, busy, onMore }: { left: boolean; busy: boolean; onMore: () => void }) {
  const { t } = useShop();
  if (!left) return null;
  return (
    <View style={{ paddingVertical: 10, alignItems: 'center' }}>
      {busy
        ? <ActivityIndicator color={C.accent} accessibilityLabel={t('common.loadingMore')} style={{ height: 46 }} />
        : <Button label={t('common.showMore')} tone="plain" onPress={onMore} style={{ minWidth: 200 }} />}
    </View>
  );
}
