import React from 'react';
import { Icon } from '@iconify/react';
import { portSubinterfacesText, portVlanText } from '@/utils/portSummary';
import { portsCarryAddress } from '@/utils/interfaceProblems';
import { useVlanNames } from '@/utils/useVlanNames';
import { useT } from '@/i18n';
import type { Port } from '@/types/network';

interface PortGridProps {
  ports: Port[];
  /** Switch, Router, Firewall…: only the ports of a router or a firewall have sub-interfaces that count */
  deviceType: string;
  selectedPortId: number | null;
  onPortSelect: (portId: number) => void;
  /** Port id → what it is linked to ("SW-Office (porta 8)"); only linked ports are present */
  linkedPorts?: ReadonlyMap<number, string>;
}

/**
 * PortGrid Component
 * Displays the ports of a device as a row of boxes that wraps, each with its
 * number, its name and its marks
 * Color coding: green (enabled/access), purple (trunk), gray (disabled)
 * A router or firewall port with sub-interfaces carries tagged frames, like a
 * trunk: it is drawn as one (letter T). On any other device the engine
 * ignores them, and so does the grid
 * A link marker in the corner flags ports that have a connection attached
 * Resting the pointer on a port says its name, its VLAN (with the name the
 * project gave it) and what it is linked to
 */
const PortGrid: React.FC<PortGridProps> = ({ ports, deviceType, selectedPortId, onPortSelect, linkedPorts }) => {
  const t = useT();
  const names = useVlanNames();
  // (the same test as the engine's: sub-interfaces count on a router or a firewall only)
  const subinterfacesCount = portsCarryAddress(deviceType);
  const hasSubinterfaces = (port: Port): boolean =>
    subinterfacesCount && (port.subinterfaces?.length ?? 0) > 0;
  const isTrunk = (port: Port): boolean => port.portType === 'trunk' || hasSubinterfaces(port);
  const getPortStatusClass = (port: Port): string => {
    if (!port.enabled) return 'port-box-disabled';
    if (isTrunk(port)) return 'port-box-trunk';
    return 'port-box-access'; // default: access mode
  };

  const getPortStatusColor = (port: Port): string => {
    if (!port.enabled) return 'var(--text-color-light)';
    if (isTrunk(port)) return 'var(--trunk-color)';
    return 'var(--ok-color)';
  };

  return (
    <div className="port-grid">
      {ports.map((port) => {
        const linkedTo = linkedPorts?.get(port.id);
        const title = t.interfaces.grid.title(
          port.name || t.interfaces.port.defaultName(port.id),
          portVlanText(port, ports, names) || (subinterfacesCount ? portSubinterfacesText(port) : ''),
          linkedTo
        );

        return (
          <button
            key={port.id}
            className={`port-box ${getPortStatusClass(port)} ${selectedPortId === port.id ? 'port-box-selected' : ''}`}
            onClick={() => onPortSelect(port.id)}
            title={title}
          >
            {/* Port Number */}
            <div className="port-number" style={{ color: getPortStatusColor(port) }}>
              {port.id}
            </div>

            {/* Port Name (if custom name set) */}
            {port.name && (
              <div className="port-name" title={port.name}>
                {port.name}
              </div>
            )}

            {/* Port Type Badge, and power over the cable next to it */}
            {port.enabled && (port.portType || port.poe || isTrunk(port)) && (
              <div className="port-type-badge">
                {isTrunk(port) && 'T'}
                {!isTrunk(port) && port.portType === 'access' && 'A'}
                {!isTrunk(port) && port.portType === 'wan' && 'W'}
                {!isTrunk(port) && port.portType === 'lan' && 'L'}
                {!isTrunk(port) && port.portType === 'dmz' && 'D'}
                {port.poe && (
                  <span className="port-poe-indicator" title={t.interfaces.grid.poe}>
                    <Icon icon="mdi:lightning-bolt" width={10} height={10} />
                  </span>
                )}
              </div>
            )}

            {/* Link Marker: a connection is attached to this port */}
            {linkedTo && (
              <div
                className="port-link-marker"
                title={t.interfaces.link.linkedToPeer(linkedTo)}
                data-testid={`port-link-marker-${port.id}`}
              >
                <Icon icon="mdi:link-variant" width={11} height={11} />
              </div>
            )}
          </button>
        );
      })}
    </div>
  );
};

export default PortGrid;
