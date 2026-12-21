import { useEffect, useRef } from 'react';
import { useUIStore } from '@/store/uiStore';
import { useNetworkStore } from '@/store/networkStore';
import { askConfirm } from '@/store/confirmStore';
import { encloseDevices } from '@/utils/areaActions';
import { useT } from '@/i18n';

const ContextMenu = () => {
  const t = useT();
  const contextMenuDevice = useUIStore((state) => state.contextMenuDevice);
  const contextMenuPosition = useUIStore((state) => state.contextMenuPosition);
  const closeContextMenu = useUIStore((state) => state.closeContextMenu);
  const setInspectorDevice = useUIStore((state) => state.setInspectorDevice);
  const openModal = useUIStore((state) => state.openModal);
  const removeDevice = useNetworkStore((state) => state.removeDevice);

  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        closeContextMenu();
      }
    };

    if (contextMenuDevice) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [contextMenuDevice, closeContextMenu]);

  // The window opens on the device as it is saved now: the menu took it when
  // it opened, and the terminal may have changed it since (a window opened
  // on the old one would put the old values back when saved). Gone from the
  // drawing in the meantime, there is nothing to open
  const handleDetails = () => {
    if (!contextMenuDevice) return;
    const device = useNetworkStore.getState().devices.find((saved) => saved.id === contextMenuDevice.id);
    closeContextMenu();
    if (!device) return;
    setInspectorDevice(device);
    openModal('inspector');
  };

  const handleConsole = () => {
    // Open the terminal already inside this device's context, by the name it
    // has now (it may have been renamed since the menu opened); a device
    // gone in the meantime has no context to open in
    const device =
      contextMenuDevice && useNetworkStore.getState().devices.find((saved) => saved.id === contextMenuDevice.id);
    if (device) {
      useUIStore.getState().setTerminalContextDevice(device.label);
    }
    openModal('codeTerminal');
    closeContextMenu();
  };

  // An area («riquadro») around the devices that are selected, when this
  // one is among them; around this one alone otherwise
  const handleEnclose = () => {
    if (!contextMenuDevice) return;
    const { selectedDeviceIds } = useNetworkStore.getState();
    const chosen = selectedDeviceIds.includes(contextMenuDevice.id)
      ? selectedDeviceIds
      : [contextMenuDevice.id];
    closeContextMenu();
    encloseDevices(chosen);
  };

  const handleDelete = async () => {
    if (!contextMenuDevice) return;
    // The menu has done its job: the question takes its place
    const { id, label } = contextMenuDevice;
    closeContextMenu();
    const confirmed = await askConfirm({
      title: t.contextMenu.device.deleteQuestion.title(label),
      detail: t.contextMenu.device.deleteQuestion.detail,
      confirmLabel: t.common.actions.delete,
      danger: true,
    });
    if (confirmed) removeDevice(id);
  };

  if (!contextMenuDevice || !contextMenuPosition) return null;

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
        <li onClick={handleDetails}>{t.contextMenu.device.details}</li>
        <li onClick={handleConsole}>{t.contextMenu.device.console}</li>
        <li onClick={handleEnclose}>{t.contextMenu.device.enclose}</li>
        <hr />
        <li className="danger" onClick={handleDelete}>
          {t.common.actions.delete}
        </li>
      </ul>
    </div>
  );
};

export default ContextMenu;
