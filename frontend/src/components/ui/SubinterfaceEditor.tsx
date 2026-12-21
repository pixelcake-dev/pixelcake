import React, { useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { CheckField, FieldRow, SelectField, TextField } from '@/components/ui/compact';
import { hintClass, labelClass, cellClass, errorClass } from '@/components/ui/compactStyles';
import DhcpPoolFields from '@/components/ui/DhcpPoolFields';
import { subSuggestedPool } from '@/utils/dhcpLabels';
import { DEFAULT_PORT_SUBNET, isVlanNumber, subinterfaceProblems } from '@/utils/interfaceProblems';
import { useT } from '@/i18n';
import type { NetworkInterfaceCard, Port, SubInterface } from '@/types';

interface SubinterfaceEditorProps {
  /** Router or Firewall: the type decides whether the zone is asked */
  deviceType: string;
  /** The port as it is in the form of the window */
  port: Port;
  /** Every port of the device as in the form (the overlap of networks is checked against them) */
  ports?: Port[];
  nics?: NetworkInterfaceCard[];
  /** What the sub-interfaces become: undefined when the last one is removed */
  onChange: (subinterfaces: SubInterface[] | undefined) => void;
  /** What the DHCP server of an interface gave out, in words, by interface key (`port:1.10`) */
  poolStatusOf?: (interfaceKey: string) => string | undefined;
}

/** The first VLAN of 10, 20, 30… that the port has no sub-interface for */
function nextVlan(subs: SubInterface[]): number {
  for (let vlan = 10; vlan <= 4090; vlan += 10) {
    if (!subs.some(sub => sub.vlan === vlan)) return vlan;
  }
  for (let vlan = 2; vlan <= 4094; vlan++) {
    if (!subs.some(sub => sub.vlan === vlan)) return vlan;
  }
  return 2;
}

interface RowProps {
  deviceType: string;
  port: Port;
  sub: SubInterface;
  index: number;
  problems: ReturnType<typeof subinterfaceProblems>;
  onChange: (patch: Partial<SubInterface>) => void;
  onRemove: () => void;
  poolStatus?: string;
}

/** What is typed in the VLAN field, read: a whole number, else NaN (which the checks refuse) */
function vlanOfText(text: string): number {
  return /^\d+$/.test(text.trim()) ? Number(text.trim()) : Number.NaN;
}

const SubinterfaceRow: React.FC<RowProps> = ({
  deviceType,
  port,
  sub,
  index,
  problems,
  onChange,
  onRemove,
  poolStatus,
}) => {
  const t = useT();
  const say = t.interfaces.port;
  const words = t.interfaces.sub;
  const isFirewall = deviceType.toLowerCase().includes('firewall');
  // What is typed is kept as typed; the sub-interface takes it each time it reads as a number
  const [text, setText] = useState(Number.isNaN(sub.vlan) ? '' : String(sub.vlan));
  useEffect(() => {
    if (!Number.isNaN(sub.vlan) && vlanOfText(text) !== sub.vlan) setText(String(sub.vlan));
  }, [sub.vlan, text]);
  // (one without a good VLAN is named by its place, as the notice that refuses to save names it)
  const vlanName = isVlanNumber(sub.vlan) ? String(sub.vlan) : '';
  const heading = words.heading(port.id, vlanName, index + 1);
  const id = `port-sub-${index}`;
  const parentOff = port.enabled === false;

  return (
    <div
      role="group"
      aria-label={heading}
      data-testid={`subinterface-${index}`}
      className="flex flex-col gap-2 rounded border border-[var(--border-color)] p-3"
    >
      <div className="flex items-baseline justify-between gap-4">
        <h5 className="text-sm font-semibold text-[var(--text-color)]">{heading}</h5>
        <button
          type="button"
          aria-label={words.removeNamed(port.id, vlanName, index + 1)}
          title={words.remove}
          className="p-1 rounded text-[var(--text-color-light)] hover:bg-[var(--bg-canvas)] hover:text-[var(--danger-color)]"
          onClick={onRemove}
        >
          <Trash2 size={16} />
        </button>
      </div>

      <FieldRow>
        <TextField
          id={`${id}-vlan`}
          label={words.vlan}
          mono
          inputMode="numeric"
          value={text}
          hint={words.vlanHint}
          error={
            // (what was typed and is no number is said as typed, as in the VLAN field of a switch)
            Number.isNaN(sub.vlan) && text.trim()
              ? t.interfaces.problems.notVlan(text.trim())
              : problems.vlan
          }
          onChange={e => {
            setText(e.target.value);
            onChange({ vlan: vlanOfText(e.target.value) });
          }}
        />
        <TextField
          id={`${id}-ip`}
          label={t.interfaces.fields.ipAddress}
          mono
          placeholder={t.interfaces.example('192.168.10.1')}
          value={sub.ip ?? ''}
          error={problems.address}
          onChange={e => onChange({ ip: e.target.value })}
        />
        <TextField
          id={`${id}-subnet`}
          label={t.interfaces.fields.subnetMask}
          mono
          placeholder={t.interfaces.example(DEFAULT_PORT_SUBNET)}
          value={sub.subnet ?? ''}
          onChange={e => onChange({ subnet: e.target.value })}
        />
        {isFirewall && (
          <SelectField
            id={`${id}-zone`}
            label={say.zone}
            value={sub.securityZone ?? ''}
            onChange={e =>
              onChange({
                securityZone:
                  e.target.value === ''
                    ? undefined
                    : (e.target.value as 'trust' | 'untrust' | 'dmz'),
              })
            }
          >
            <option value="">{say.zones.none}</option>
            <option value="trust">{say.zones.trust}</option>
            <option value="untrust">{say.zones.untrust}</option>
            <option value="dmz">{say.zones.dmz}</option>
          </SelectField>
        )}
        <CheckField
          id={`${id}-enabled`}
          label={words.enabled}
          inRow
          span={isFirewall ? 2 : 2}
          checked={sub.enabled !== false}
          onChange={enabled => onChange({ enabled: enabled ? undefined : false })}
        />
        <CheckField
          id={`${id}-nat`}
          label={say.nat}
          inRow
          checked={sub.nat === true}
          onChange={nat => onChange({ nat: nat ? true : undefined })}
        />
        {problems.overlap && (
          <span className={`col-span-4 ${errorClass}`} role="alert">
            {problems.overlap}
          </span>
        )}
        {sub.nat && !(sub.ip ?? '').trim() && (
          <span className={`col-span-4 ${errorClass}`} role="alert">
            {words.natWithoutAddress}
          </span>
        )}
        {parentOff && <span className={`col-span-4 ${hintClass}`}>{words.portDisabled}</span>}
      </FieldRow>

      <DhcpPoolFields
        idPrefix={id}
        pool={sub.dhcpServer}
        onChange={dhcpServer => onChange({ dhcpServer })}
        suggestion={subSuggestedPool(deviceType, port.id, {
          ...sub,
          ip: sub.ip?.trim(),
          subnet: sub.subnet?.trim() || undefined,
        })}
        gatewayHint={words.dhcpGatewayHint}
        error={problems.pool}
        status={poolStatus}
      />

      <div className="flex flex-col gap-0.5">
        <label htmlFor={`${id}-notes`} className={labelClass}>
          {t.interfaces.fields.notes}
        </label>
        <textarea
          id={`${id}-notes`}
          className={cellClass}
          rows={1}
          placeholder={words.notesPlaceholder}
          value={sub.description ?? ''}
          onChange={e => onChange({ description: e.target.value })}
        />
      </div>
    </div>
  );
};

/**
 * SubinterfaceEditor
 * The sub-interfaces of a router or firewall port (a router on a stick), in
 * the window of the port: one block each, with its VLAN, its address, its
 * zone, NAT, DHCP server and notes, and what is wrong with it said under the
 * field. Nothing is saved here: each change goes to the form of the window.
 */
const SubinterfaceEditor: React.FC<SubinterfaceEditorProps> = ({
  deviceType,
  port,
  ports,
  nics = [],
  onChange,
  poolStatusOf,
}) => {
  const t = useT();
  const words = t.interfaces.sub;
  const subs = port.subinterfaces ?? [];
  // (the port as typed stands in its place among the others: the checks tell them apart by identity)
  const allPorts = (ports ?? [port]).map(candidate =>
    candidate.id === port.id ? port : candidate
  );

  // Each block keeps a key of its own while the window is open, so that what
  // it holds as typed (a VLAN that is not one yet, a DHCP range switched off)
  // stays with its sub-interface when one above it is removed. Not the
  // position, which passes to the next; not the object, which is new at each
  // keystroke. Those the port came with get theirs at the first drawing.
  const keys = useRef<number[]>([]);
  const nextKey = useRef(0);
  while (keys.current.length < subs.length) keys.current.push(nextKey.current++);
  if (keys.current.length > subs.length) keys.current.length = subs.length;

  const change = (index: number, patch: Partial<SubInterface>) =>
    onChange(subs.map((sub, position) => (position === index ? { ...sub, ...patch } : sub)));
  const add = () => {
    keys.current.push(nextKey.current++);
    onChange([...subs, { vlan: nextVlan(subs) }]);
  };
  const remove = (index: number) => {
    keys.current.splice(index, 1);
    const rest = subs.filter((_, position) => position !== index);
    onChange(rest.length > 0 ? rest : undefined);
  };

  return (
    <section aria-label={words.title} className="flex flex-col gap-2" data-testid="subinterfaces">
      <div className="flex items-center justify-between gap-4">
        <h4 className="text-sm font-semibold text-[var(--text-color)]">{words.title}</h4>
        <Button variant="secondary" size="sm" onClick={add}>
          <Plus size={14} />
          {words.add}
        </Button>
      </div>
      <p className={hintClass}>{subs.length === 0 ? words.none : words.intro}</p>
      {subs.map((sub, index) => (
        <SubinterfaceRow
          key={keys.current[index]}
          deviceType={deviceType}
          port={port}
          sub={sub}
          index={index}
          problems={subinterfaceProblems(deviceType, allPorts, port, index, nics)}
          onChange={patch => change(index, patch)}
          onRemove={() => remove(index)}
          poolStatus={
            Number.isNaN(sub.vlan) ? undefined : poolStatusOf?.(`port:${port.id}.${sub.vlan}`)
          }
        />
      ))}
    </section>
  );
};

export default SubinterfaceEditor;
