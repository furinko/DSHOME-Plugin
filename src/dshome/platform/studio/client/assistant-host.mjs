export const WHALE_SESSION_SLOT = 'whale.assistant.session';

export function computeWhaleEmbeddedPhase() {
  return { phase: 'active', hero: false };
}

export function createWhaleHostSlotComponents() {
  function FixedChatConversationView(props) {
    return props.renderSlot('conversation.session', { view: 'chat' });
  }
  const CONTENT_SLOTS = Object.freeze({ views: FixedChatConversationView });

  function WhaleConversationSlotPanel(props) {
    const { renderFactorySlot } = props;
    const { phase, hero } = computeWhaleEmbeddedPhase();
    const onWorkspaceSelected = typeof props.onWorkspaceSelected === 'function' ? props.onWorkspaceSelected : () => {};
    return renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero, onWorkspaceSelected }, {
      slots: CONTENT_SLOTS,
    });
  }

  return { FixedChatConversationView, WhaleConversationSlotPanel };
}

export function registerWhaleHostSlots(ctx, components) {
  return ctx.slots.register({ name: WHALE_SESSION_SLOT }, components.WhaleConversationSlotPanel);
}
