/** The window of a device: its frame, the first tab, saving */

import { common } from './common';
import { formatCount } from '../numbers';

/** A number of things as Italian writes it («14.891») */
const amount = (value: number) => formatCount('it', value);

// The tabs a sentence sends to, named as the window names them
const portsTab = common.quote(common.deviceTabs.ports);
const cardsTab = common.quote(common.deviceTabs.cards);

export const inspector = {
  title: (deviceName: string) => `Modifica: ${deviceName}`,

  /** Over the tabs: an address of the device, as it is in the form, that other devices have too */
  addressConflict: (address: string, devices: string[]) =>
    devices.length === 0
      ? ''
      : `Indirizzo in conflitto: ${address} è anche su ${
          devices.length === 1 ? devices[0] : `${devices.slice(0, -1).join(', ')} e ${devices[devices.length - 1]}`
        }. Finché resta su più dispositivi, una domanda verso questo indirizzo o da questo indirizzo ` +
        'non ha una risposta di cui fidarsi.',

  /** The first tab: what the device is, how it is addressed */
  general: {
    identity: {
      legend: 'Identità',
      type: 'Tipo',
      name: 'Nome del dispositivo',
      /** Under the name, when another device of the canvas has it (whatever its case) */
      nameTaken: 'Un altro dispositivo ha già questo nome',
      vendor: 'Vendor',
      vendorPlaceholder: 'es. Cisco, HP, Dell…',
      location: 'Posizione',
      locationPlaceholder: 'es. Rack 01, Ufficio 102…',
      notes: 'Note',
      notesPlaceholder: 'Testo libero. Si legge anche sul disegno, fermando il puntatore sul dispositivo.',
    },

    network: {
      legend: 'Rete',
      /** A device addressed through its cards: the group is about the first one */
      legendOfCard: (cardName: string) => `Rete · ${cardName}`,
      gatewayDefaultRoute: 'Gateway (rotta predefinita)',
      /** Under the address of a router or of a firewall */
      namedByAddress:
        "L'indirizzo qui sopra è quello con cui il dispositivo viene nominato; le reti a cui è collegato sono gli indirizzi delle sue porte.",
      /** Under the address of the first card. `<peer/>` is what the card is linked to, `<tab>` opens the tab of the cards */
      firstCard: {
        linkedTo: 'Collegata a <peer/>.',
        noCable: 'Nessun cavo collegato.',
        onlyCard: `Nome, velocità e MAC della scheda sono nella <tab>scheda ${cardsTab}</tab>.`,
        firstOfSeveral: (count: number) =>
          `È la prima di ${amount(count)} schede, quella con cui il dispositivo viene nominato: le altre, e nome, velocità e MAC di ciascuna, sono nella <tab>scheda ${cardsTab}</tab>.`,
      },
    },

    vlans: {
      hintSwitch: `Le VLAN che lo switch conosce: le altre vengono scartate. Vuoto: tutte. La VLAN di ogni porta si sceglie nella scheda ${portsTab}.`,
      hintOther:
        'Le VLAN che il dispositivo accetta con etichetta su una porta trunk. Vuoto: solo traffico senza etichetta.',
    },

    /** The ports of a router or of a firewall, and those of a switch */
    portsInUse: 'Porte in uso',
    ports: 'Porte',

    stp: {
      enabled: 'STP attivo',
      mode: 'Modalità STP',
      bridgePriority: 'Priorità del bridge',
      bridgePriorityHint: 'Da 0 a 61440 a passi di 4096 (predefinita 32768).',
      mac: 'Indirizzo MAC',
      /** What the switch is in the tree of the drawing as it is saved (not as it is in the form) */
      role: 'Ruolo nel disegno',
      root: 'Radice',
      towardsRoot: (port: number | undefined) =>
        port === undefined ? 'Verso la radice' : `Verso la radice: porta ${port}`,
      rootName: 'Radice',
      /** The switch takes no part: it is turned off, or it is out of order (a simulated failure) */
      notTaking: 'Non partecipa: spanning tree spento.',
      notTakingDown: 'Non partecipa: il dispositivo è guasto.',
      oneTree: "Per ora la modalità non cambia il risultato: l'albero è uno solo per tutte le VLAN.",
      /** A loop where spanning tree is off on every switch: this switch is one of `devices` ... */
      storm: (devices: string[]) =>
        `Tempesta di broadcast: questo switch è in un anello senza spanning tree (${devices.join(', ')}). ` +
        'Le VLAN coinvolte non passano. Accendi lo spanning tree su almeno uno di quegli switch.',
      /** ... or the storm of a loop of `devices` reaches it */
      stormReaches: (devices: string[]) =>
        `Tempesta di broadcast: arriva fin qui da un anello senza spanning tree (${devices.join(', ')}). ` +
        'Le VLAN coinvolte non passano.',
    },
  },

  /** What the window answers when it does not do what was asked */
  toasts: {
    nameRequired: 'Il nome è obbligatorio',
    nameAndIpRequired: 'Nome e IP sono obbligatori',
    portsWithCable: (portIds: number[]) =>
      portIds.length === 1
        ? `La porta ${portIds[0]} ha un cavo collegato: scollegalo prima di togliere la porta`
        : `Le porte ${portIds.join(', ')} hanno un cavo collegato: scollega i cavi prima di togliere le porte`,
    /** A row of a tab that cannot be saved: which one, then what is wrong with it */
    routeProblem: (row: number, problem: string) => `Rotta ${row}: ${problem}`,
    ruleProblem: (row: number, problem: string) => `Regola ${row}: ${problem}`,
    forwardProblem: (row: number, problem: string) => `Inoltro ${row}: ${problem}`,
    recordProblem: (row: number, problem: string) => `Record DNS ${row}: ${problem}`,
  },
};
