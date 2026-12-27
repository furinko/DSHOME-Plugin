export function isPageVisible() {
  if (typeof document === 'undefined') return true;
  return document.hidden !== true && document.visibilityState !== 'hidden';
}

export function isLiveView(active, pageVisible) {
  return active !== false && pageVisible !== false;
}

export function usePageVisible(React) {
  const [visible, setVisible] = React.useState(isPageVisible);
  React.useEffect(() => {
    const doc = typeof document === 'undefined' ? null : document;
    if (!doc) return undefined;
    const update = () => setVisible(isPageVisible());
    update();
    doc.addEventListener?.('visibilitychange', update);
    return () => doc.removeEventListener?.('visibilitychange', update);
  }, []);
  return visible;
}
