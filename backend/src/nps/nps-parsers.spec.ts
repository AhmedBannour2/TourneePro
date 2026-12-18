import * as XLSX from 'xlsx';
import {
  parseBringgTabs,
  categoryFor,
  isStpLabel,
  parseMesReponsesItems,
  parseNpsPrevisionnelGrid,
  parseNpsResponsesWorkbook,
  parseNum,
  PdfTextItem,
  withFingerprints,
} from './nps-parsers';

describe('nps-parsers', () => {
  describe('labels and numbers', () => {
    it('recognises every STP label variant', () => {
      for (const l of ['STP', 'STP_GV', 'STP-SPC', 'STP_Mono', 'stp-install', 'STP 1']) {
        expect(isStpLabel(l)).toBe(true);
      }
      for (const l of ['STT', 'STT_SPC', 'ASTP', '', null]) expect(isStpLabel(l)).toBe(false);
    });

    it('maps labels to ranking groups', () => {
      expect(categoryFor('STP')).toBe('Standard');
      expect(categoryFor('STP_GV')).toBe('GV');
      expect(categoryFor('STP-MONO')).toBe('Mono');
      expect(categoryFor('STP_SPC')).toBe('SPC');
      expect(categoryFor('STP-INSTALL')).toBe('Instal');
    });

    it('parses French-formatted numbers', () => {
      expect(parseNum('99,60')).toBe(99.6);
      expect(parseNum('12,50%')).toBe(12.5);
      expect(parseNum('1 577')).toBe(1577);
      expect(parseNum('-%')).toBeNull();
      expect(parseNum('')).toBeNull();
      expect(parseNum(7)).toBe(7);
    });
  });

  describe('parseNpsPrevisionnelGrid', () => {
    it('reads Garonor blocks (score final, Bringg, NPS) side by side', () => {
      const header = [
        'Rang',
        'Prestataire',
        'Score final',
        'Taux de non livré (%)',
        'Note Bringg',
        'Score NPS (%)',
        'Taux de réponse NPS (%)',
        'Nombre de commandes',
      ];
      const grid = [
        [],
        ['Mise à\njour le\n11/12/2026', 'Classement NPS prévisionnel — Décembre 2026'],
        [],
        [],
        ['Groupe : Standard', '', '', '', '', '', '', '', '', 'Groupe : GV'],
        [...header, '', ...header],
        [
          '1',
          'SPEEGO',
          '99,60',
          '4,1',
          '5',
          '100',
          '1,4',
          '73',
          '',
          '1',
          'TRANSTAM_GV',
          '100,00',
          '0',
          '5',
          '100',
          '8,3',
          '24',
        ],
        [
          '2',
          'STP',
          '98,50',
          '6,5',
          '4,8',
          '100',
          '4,7',
          '170',
          '',
          '2',
          '⚠️ STP_GV',
          '99,00',
          '0',
          '5',
          '100',
          '10',
          '10',
        ],
        ['3', 'BAW', '37,70', '5,1', '4,7', '0', '1,4', '215'],
      ];
      const { snapshotDate, rows } = parseNpsPrevisionnelGrid(grid);

      expect(snapshotDate?.toISOString().slice(0, 10)).toBe('2026-12-11');
      expect(rows.filter((r) => r.group === 'Standard')).toHaveLength(3);
      expect(rows.filter((r) => r.group === 'GV')).toHaveLength(2);
      expect(rows.find((r) => r.group === 'Standard' && r.isStp)).toMatchObject({
        rank: 2,
        prestataire: 'STP',
        scoreFinal: 98.5,
        nonDeliveredRate: 6.5,
        bringgRating: 4.8,
        npsScore: 100,
        responseRate: 4.7,
        orderCount: 170,
      });
      // Warning emoji stripped from the company name.
      expect(rows.find((r) => r.group === 'GV' && r.isStp)?.prestataire).toBe('STP_GV');
    });

    it('reads Alfortville blocks and gives tied NPS the same rank', () => {
      const grid = [
        [],
        ['Mise à\njour le\n12/12/2026', 'Classement — NOVEMBRE 2026'],
        [],
        [],
        ['Groupe : Standard'],
        [
          '',
          'Prestataire',
          'Score final',
          'Taux de non livré (%)',
          'Note NPS',
          '%détracteurs',
          '%Neutres',
          '%Promoteurs',
        ],
        ['1', 'AK', '', '', '100', '0,00%', '0,00%', '100,00%'],
        ['2', 'DREAMTEAM', '', '', '87,5', '0,00%', '12,50%', '87,50%'],
        ['3', 'STP', '', '', '87,5', '0,00%', '12,50%', '87,50%'],
        ['4', 'MNS', '', '', '11,11', '11,11%', '66,67%', '22,22%'],
        ['5'],
      ];
      const { snapshotDate, rows } = parseNpsPrevisionnelGrid(grid);
      expect(snapshotDate?.toISOString().slice(0, 10)).toBe('2026-12-12');
      expect(rows).toHaveLength(4);
      expect(rows.map((r) => r.rank)).toEqual([1, 2, 2, 4]);
      expect(rows.find((r) => r.isStp)).toMatchObject({
        npsScore: 87.5,
        detractorPct: 0,
        neutralPct: 12.5,
        promoterPct: 87.5,
        scoreFinal: null,
      });
    });
  });

  describe('parseNpsResponsesWorkbook', () => {
    it('keeps only STP rows and splits date / tour', () => {
      const ws = XLSX.utils.aoa_to_sheet([
        [
          'NPS',
          'Commentaire',
          null,
          null,
          'Rech v bringg PRESTA',
          'Rech v bringg LIV 1',
          'Rech v bringg LIV 2',
          'N° tournée',
        ],
        [8, 'Bien', 'Rapidité +', null, 'PRISMA2.0', 'Mohamed', 'Djamel', '01/12/2026 810'],
        [10, 'Parfait', 'Délais respectés +', null, 'STP', 'Adem', 'Wasim', '01/12/2026 830'],
        [3, null, null, null, 'STP-MONO', 'Alaa', '?', '05/12/2026 603'],
      ]);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'NPS Satisfaction');
      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

      const rows = parseNpsResponsesWorkbook(buf);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        tourCode: '830',
        prestataire: 'STP',
        category: 'Standard',
        driver1: 'Adem',
        driver2: 'Wasim',
        npsScore: 10,
        comment: 'Parfait',
        tags: 'Délais respectés +',
      });
      expect(rows[0].date.toISOString().slice(0, 10)).toBe('2026-12-01');
      expect(rows[1]).toMatchObject({ category: 'Mono', driver2: null, comment: null });
    });
  });

  describe('parseMesReponsesItems', () => {
    const at = (str: string, center: number, y: number): PdfTextItem => ({
      str,
      x: center - str.length,
      y,
      width: str.length * 2,
    });
    const comment = (str: string, y: number): PdfTextItem => ({ str, x: 377, y, width: 100 });
    const header = [
      at('Date', 84, 684),
      at('NPS', 122, 684),
      at('Satis', 147, 684),
      at('Équipe', 196, 684),
      at('Livreur 1', 268, 684),
      at('Livreur 2', 340, 684),
      at('Commentaire', 468, 684),
    ];
    const row = (
      y: number,
      date: string,
      nps: string,
      sat: string,
      team: string,
      l1: string,
      l2?: string,
    ) => [
      at(date, 84, y),
      at(nps, 122, y),
      at(sat, 147, y),
      at(team, 196, y),
      at(l1, 268, y),
      ...(l2 ? [at(l2, 340, y)] : []),
    ];

    it('attaches multi-line comments centred on their row, even above the date', () => {
      const page = [
        ...header,
        // Tall row: 3 comment lines centred on y=600 (two above the date baseline).
        comment('Ligne 1', 606.4),
        comment('Ligne 2', 600),
        comment('Ligne 3', 593.6),
        ...row(600, '02/11/2026', '10', '5', 'STP', 'Romain', 'billel'),
        // Row without comment.
        ...row(570, '03/11/2026', '9', '4', 'STP_SPC', 'abdel'),
        // One-line comment.
        ...row(550, '04/11/2026', '2', '1', 'STP', 'many', 'Romain'),
        comment('Livreurs lunaires', 550),
      ];
      // Page 2 has no header: column positions carry over.
      const page2 = [
        ...row(700, '30/11/2026', '10', '5', 'STP_Mono', 'Romain'),
        comment('Top', 700),
      ];

      const rows = parseMesReponsesItems([page, page2]);
      expect(rows).toHaveLength(4);
      expect(rows[0]).toMatchObject({
        prestataire: 'STP',
        driver1: 'Romain',
        driver2: 'billel',
        npsScore: 10,
        satisfaction: 5,
        comment: 'Ligne 1\nLigne 2\nLigne 3',
      });
      expect(rows[1]).toMatchObject({ category: 'SPC', driver2: null, comment: null });
      expect(rows[2]).toMatchObject({ npsScore: 2, comment: 'Livreurs lunaires' });
      expect(rows[3]).toMatchObject({ category: 'Mono', comment: 'Top' });
      expect(rows[3].date.toISOString().slice(0, 10)).toBe('2026-11-30');
    });

    it('fails clearly when the table header is missing', () => {
      expect(() => parseMesReponsesItems([[at('hello', 10, 10)]])).toThrow(/En-tête/);
    });
  });

  describe('withFingerprints', () => {
    it('is stable across runs and separates identical answers in one file', () => {
      const base = {
        date: new Date(Date.UTC(2026, 10, 30)),
        tourCode: null,
        prestataire: 'STP',
        category: 'Standard' as const,
        driver1: 'imed',
        driver2: 'billel 1',
        npsScore: 10,
        satisfaction: 5,
        comment: null,
        tags: null,
        source: 'pdf' as const,
      };
      const a = withFingerprints('GARONOR', [base, { ...base }]);
      const b = withFingerprints('GARONOR', [base, { ...base }]);
      expect(a[0].fingerprint).not.toBe(a[1].fingerprint);
      expect(a.map((r) => r.fingerprint)).toEqual(b.map((r) => r.fingerprint));
      expect(withFingerprints('F166', [base])[0].fingerprint).not.toBe(a[0].fingerprint);
    });
  });
});

describe('parseBringgTabs (Google Sheets grids)', () => {
  it('reads STP tours, clients and ratings from the tabs', () => {
    const params: unknown[][] = [
      [
        '17/12/2026',
        'Task External ID',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        'Tous',
        '369',
      ],
      [
        '1',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '17/12/2026',
        '252',
        'ID-1',
        '17/12/2026 14:48:13',
        '["no reason"]',
        '5',
        '17/12/2026',
        '252',
        'ID',
        '17/12/2026 252',
        'STP 1',
        'billel ',
        'abdel',
        '',
        '',
        '252',
        '8',
      ],
      [
        '2',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '17/12/2026',
        '501',
        'ID-2',
        '17/12/2026 14:43:48',
        '["Retard de la livraison"]',
        '2',
        '17/12/2026',
        '501',
        'ID',
        '17/12/2026 501',
        'PROCOM 1',
        'igor',
        'mo',
        '',
        '',
        '501',
        '4',
      ],
      [
        '3',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '17/12/2026',
        '252',
        'ID-3',
        '17/12/2026 13:00:00',
        '["Attitude du livreur"]',
        '4',
        '17/12/2026',
        '252',
        'ID',
        '17/12/2026 252',
        'STP 1',
        'billel ',
        'abdel',
      ],
    ];
    const r = parseBringgTabs({
      'Affichage Monitoring': [['Date : 17/12/2026'], ['Monitoring Bringg F164']],
      Paramètre: params,
      'Plan du jour': [
        ['date', '12/17/26'],
        ['252', 'après midi', 'STP 1', 'billel ', 'abdel'],
      ],
    });
    expect(r.platformCode).toBe('GARONOR');
    expect(r.date?.toISOString().slice(0, 10)).toBe('2026-12-17');
    expect(r.tours).toEqual([
      expect.objectContaining({
        tourCode: '252',
        category: 'Standard',
        driver1: 'billel',
        clientCount: 8,
      }),
    ]);
    expect(r.ratings.map((x) => [x.externalId, x.rating, x.reasons])).toEqual([
      ['ID-1', 5, null],
      ['ID-3', 4, 'Attitude du livreur'],
    ]);
  });
});
