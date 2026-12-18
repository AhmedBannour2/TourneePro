import {
  CandidateTour,
  crewDiffers,
  groupOfTourType,
  matchAnswer,
  matchTourCheckingNames,
  nameKey,
  resolveNamedPeople,
  sameName,
} from './nps-matching';

const tour = (tourCode: string, tourType: string, ...names: string[]): CandidateTour => ({
  tourCode,
  tourType,
  crew: names.map((n, i) => ({ employeeId: `${tourCode}-${i}`, name: n })),
});

describe('nps-matching', () => {
  it('normalises first names across spellings', () => {
    expect(nameKey('Lassad')).toBe(nameKey('lassaad stp'));
    expect(nameKey('billel 1')).toBe(nameKey('bilel stp'));
    expect(nameKey('Khaled ch')).toBe('khaled');
    expect(nameKey('Élodie')).toBe('elodie');
    expect(nameKey(null)).toBe('');
  });

  it('maps our tour types to ranking groups', () => {
    expect(groupOfTourType('Install')).toBe('Instal');
    expect(groupOfTourType('Spéciale')).toBe('SPC');
    expect(groupOfTourType('Mono')).toBe('Mono');
    expect(groupOfTourType('GV')).toBe('GV');
    expect(groupOfTourType('Après-midi')).toBe('Standard');
    expect(groupOfTourType(null)).toBe('Standard');
  });

  it('matches by tour number when the answer has one, ignoring the sheet names', () => {
    const tours = [
      tour('830', 'Standard', 'adem benyalaa', 'Rachad Stp'),
      tour('892', 'Spéciale', 'moncef'),
    ];
    const res = matchAnswer(
      { tourCode: '830', category: 'Standard', driver1: 'Adem', driver2: 'Wasim' },
      tours,
    );
    expect(res).toMatchObject({ matchedBy: 'tour', tourCode: '830' });
    expect(res.matchedBy && res.crew.map((c) => c.name)).toEqual(['adem benyalaa', 'Rachad Stp']);
  });

  it('does not guess when the numbered tour has no crew', () => {
    const res = matchAnswer(
      { tourCode: '999', category: 'Standard', driver1: 'Adem', driver2: null },
      [tour('999', 'Standard'), tour('830', 'Standard', 'adem')],
    );
    expect(res.matchedBy).toBeNull();
  });

  it('matches by crew names when there is no tour number, preferring the same category', () => {
    const tours = [
      tour('201', 'Standard', 'Romain Stp', 'bilel stp'),
      tour('603', 'Mono', 'Romain Stp'),
    ];
    const mono = matchAnswer(
      { tourCode: null, category: 'Mono', driver1: 'Romain', driver2: null },
      tours,
    );
    expect(mono).toMatchObject({ matchedBy: 'names', tourCode: '603' });

    const pair = matchAnswer(
      { tourCode: null, category: 'Standard', driver1: 'Romain', driver2: 'billel' },
      tours,
    );
    expect(pair).toMatchObject({ matchedBy: 'names', tourCode: '201' });
  });

  it('refuses to pick between two equally plausible tours', () => {
    const tours = [
      tour('201', 'Standard', 'many', 'imed'),
      tour('202', 'Standard', 'many', 'nour'),
    ];
    const res = matchAnswer(
      { tourCode: null, category: 'Standard', driver1: 'many', driver2: null },
      tours,
    );
    expect(res.matchedBy).toBeNull();
  });
});

describe('crewDiffers', () => {
  const crew = (...names: string[]) => names.map((n, i) => ({ employeeId: String(i), name: n }));
  it('accepts the same crew under other spellings', () => {
    expect(crewDiffers(crew('Romain Stp', 'bilel stp'), ['Romain', 'billel 1'])).toBe(false);
  });
  it('flags a missing teammate and an unexpected one', () => {
    expect(crewDiffers(crew('many'), ['many', 'nour'])).toBe(true);
    expect(crewDiffers(crew('Moncef', 'Romain'), ['Romain', 'billel'])).toBe(true);
  });
  it('does not flag when Boulanger gave no names', () => {
    expect(crewDiffers(crew('many'), [null, null])).toBe(false);
  });
});

describe('matchTourCheckingNames (Bringg)', () => {
  const tours = [
    tour('503', 'Install', 'lassaad stp', 'karim'),
    tour('504', 'Install', 'Other Stp'),
    tour('817', 'Standard', 'khaled ch', 'yassine zenkri'),
  ];

  it('keeps the tour number when the named crew is on it', () => {
    const r = matchTourCheckingNames(
      { tourCode: '817', category: 'Standard', driver1: 'khaled ch', driver2: 'Yassine' },
      tours,
    );
    expect(r).toMatchObject({ matchedBy: 'tour', tourCode: '817' });
  });

  it('follows the names when the tour number points at another crew', () => {
    const r = matchTourCheckingNames(
      { tourCode: '504', category: 'Instal', driver1: 'lassad', driver2: 'karim' },
      tours,
    );
    expect(r).toMatchObject({ matchedBy: 'names', tourCode: '503' });
  });

  it('follows the names when our side has no such tour', () => {
    const r = matchTourCheckingNames(
      { tourCode: '999', category: 'Instal', driver1: 'lassad', driver2: null },
      tours,
    );
    expect(r).toMatchObject({ matchedBy: 'names', tourCode: '503' });
  });

  it('keeps the tour number when the names match nobody', () => {
    const r = matchTourCheckingNames(
      { tourCode: '504', category: 'Instal', driver1: 'zorro', driver2: null },
      tours,
    );
    expect(r).toMatchObject({ matchedBy: 'tour', tourCode: '504' });
  });
});

describe('sameName', () => {
  it('accepts the spellings seen in Boulanger files', () => {
    expect(sameName('Bahri', 'Behri Stp')).toBe(true);
    expect(sameName('Sohaib', 'Sohayal Stp')).toBe(true);
    expect(sameName('lassad', 'lassaad stp')).toBe(true);
    expect(sameName('Achraf 1', 'Achraf Stp')).toBe(true);
  });
  it('keeps different names apart', () => {
    expect(sameName('Omar', 'Amir Stp')).toBe(false);
    expect(sameName('Karim', 'Rachad Stp')).toBe(false);
    expect(sameName('Ali', 'alaa stp')).toBe(false);
  });
});

describe('resolveNamedPeople', () => {
  const employees = [
    { employeeId: 'r', name: 'Rachad Stp' },
    { employeeId: 'a', name: 'Achraf Stp' },
    { employeeId: 'kc', name: 'khaled ch' },
    { employeeId: 'kg', name: 'khaled gherwel' },
  ];
  const rachad = [{ employeeId: 'r', name: 'Rachad Stp' }];

  it('adds the aide missing from our assignment', () => {
    const r = resolveNamedPeople(['Rachad', 'Achraf 1'], rachad, employees, new Set());
    expect(r.added.map((e) => e.employeeId)).toEqual(['a']);
  });
  it('does not add someone who worked on another tour that day', () => {
    const r = resolveNamedPeople(['Rachad', 'Achraf'], rachad, employees, new Set(['a']));
    expect(r.added).toEqual([]);
    expect(r.unresolved).toEqual(['Achraf']);
  });
  it('does not guess between two employees with the same first name', () => {
    expect(resolveNamedPeople(['Khaled'], [], employees, new Set()).added).toEqual([]);
    expect(resolveNamedPeople(['khaled ch'], [], employees, new Set()).added[0].employeeId).toBe(
      'kc',
    );
  });
  it('leaves unknown names unresolved', () => {
    expect(resolveNamedPeople(['Ali'], [], employees, new Set()).unresolved).toEqual(['Ali']);
  });
});
