export const WHALE_SESSION_SLOT = 'whale.assistant.session';

export function computeWhaleEmbeddedPhase(session = {}, conversation = {}, summaryBlank) {
  const targets = conversation.activeTargets?.size ?? 0;
  const active = targets > 0 || (!session.blank && !session.awaitingFirstTurn) || Boolean(session.running);
  const shellPhase = active ? 'active' : (session.promptAttempted ? 'engaging' : 'blank');
  const settling = shellPhase === 'blank' && session.openState === 'loading' && summaryBlank !== true;
  const hero = shellPhase === 'blank' && (session.openState === 'open' || summaryBlank === true);
  return { phase: settling ? 'settling' : (hero ? 'hero' : 'active'), hero, shellPhase };
}

export function createWhaleHostSlotComponents() {
  function FixedChatConversationView(props) {
    return props.renderSlot('conversation.session', { view: 'chat' });
  }
  const CONTENT_SLOTS = Object.freeze({ views: FixedChatConversationView });

  function WhaleConversationSlotPanel(props) {
    const { sessionId, useSession, useConversation, useSessions, renderFactorySlot } = props;
    const session = useSession(value => value);
    const conversation = useConversation(value => value);
    const summaryBlank = useSessions(state => state.byId[sessionId]?.blank);
    const { phase, hero } = computeWhaleEmbeddedPhase(session, conversation, summaryBlank);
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
