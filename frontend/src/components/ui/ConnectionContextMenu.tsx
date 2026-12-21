import { useEffect, useRef } from 'react';
import { useUIStore } from '@/store/uiStore';
import { useNetworkStore } from '@/store/networkStore';
import { askConfirm } from '@/store/confirmStore';
import { useT } from '@/i18n';

const ConnectionContextMenu = () => {
  const t = useT();
  const contextMenuConnection = useUIStore((state) => state.contextMenuConnection);
  const contextMenuPosition = useUIStore((state) => state.contextMenuPosition);
  const closeContextMenu = useUIStore((state) => state.closeContextMenu);
  const setInspectorConnection = useUIStore((state) => state.setInspectorConnection);
  const openModal = useUIStore((state) => state.openModal);
  const removeConnection = useNetworkStore((state) => state.removeConnection);

  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        closeContextMenu();
      }
    };

    if (contextMenuConnection) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [contextMenuConnection, closeContextMenu]);

  // The window opens on the cable as it is saved now, not as it was when the
  // menu opened; gone from the drawing in the meantime, there is nothing to open
  const handleEdit = () => {
    if (!contextMenuConnection) return;
    const connection = useNetworkStore.getState().getConnection(contextMenuConnection.id);
    closeContextMenu();
    if (!connection) return;
    setInspectorConnection(connection);
    openModal('connectionInspector');
  };

  const handleDelete = async () => {
    if (!contextMenuConnection) return;
    // The menu has done its job: the question takes its place
    const { id } = contextMenuConnection;
    closeContextMenu();
    const confirmed = await askConfirm({
      title: t.contextMenu.connection.deleteQuestion.title,
      confirmLabel: t.common.actions.delete,
      danger: true,
    });
    if (confirmed) removeConnection(id);
  };

  if (!contextMenuConnection || !contextMenuPosition) return null;

  return (
    <div
      ref={menuRef}
      className="context-menu show"
      style={{
        position: 'fixed',
        top: `${contextMenuPosition.y}px`,
        left: `${contextMenuPosition.x}px`,
      }}
    >
      <ul>
        <li onClick={handleEdit}>{t.contextMenu.connection.edit}</li>
        <hr />
        <li className="danger" onClick={handleDelete}>
          {t.contextMenu.connection.delete}
        </li>
      </ul>
    </div>
  );
};

export default ConnectionContextMenu;
