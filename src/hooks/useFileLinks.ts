import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { fileLinkToShow, requestFileLinks, subscribeFileLinks } from '@services/fileLinkService';

/**
 * Working addresses for the Discord files a component shows. Pass every link
 * it draws, then look each one up with the returned function: undefined means
 * a fresh link is on its way. Redraws only when one of these links changes.
 */
export const useFileLinks = (urls: Array<string | undefined>): ((url: string | undefined) => string | undefined) => {
  const key = urls.filter(Boolean).join('\n');
  const getSnapshot = useCallback(
    () => (key ? key.split('\n').map((url) => fileLinkToShow(url) ?? '').join('\n') : ''),
    [key],
  );
  const shown = useSyncExternalStore(subscribeFileLinks, getSnapshot);
  // `shown` is here so a link that expires while it is on screen is asked about too.
  useEffect(() => (key ? requestFileLinks(key.split('\n')) : undefined), [key, shown]);
  return fileLinkToShow;
};
