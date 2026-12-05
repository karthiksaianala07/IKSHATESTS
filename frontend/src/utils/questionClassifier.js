import { NCERT_CHAPTERS, NCERT_SUBTOPICS, getSubtopics } from '../config/ncertChapters.js';

const COMMON_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'onto', 'upon', 'about', 'above',
  'below', 'between', 'among', 'which', 'what', 'when', 'where', 'whose', 'find', 'calculate',
  'determine', 'evaluate', 'value', 'following', 'given', 'let', 'assume', 'show', 'prove',
  'then', 'than', 'such', 'each', 'every', 'both', 'all', 'any', 'some', 'are', 'was', 'were',
  'have', 'has', 'had', 'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might',
  'not', 'but', 'only', 'also', 'respectively', 'ratio', 'two', 'one', 'three', 'four',
  'law', 'laws', 'principle', 'principles', 'theory', 'concept', 'concepts', 'basic',
  'properties', 'introduction', 'some', 'applications', 'application', 'problems', 'problem',
  'equation', 'equations', 'formula', 'system', 'general', 'special', 'case', 'cases'
]);

/**
 * Curated domain keyword & LaTeX pattern boosts per Subject -> Chapter.
 * Gives strong signal when question wording uses formulas or technical terms
 * that may not literally repeat the chapter title.
 */
const CHAPTER_DOMAIN_SIGNALS = {
  Physics: {
    'Units and Measurements': ['dimension', 'dimensional', 'vernier', 'screw gauge', 'significant figure', 'percentage error', 'parallax', 'mlt', 'least count'],
    'Motion in a Straight Line': ['kinematic', 'displacement', 'uniform acceleration', 'free fall', 'vertically upwards', 'maximum height', 'stopping distance', 'v-t graph', 'x-t graph', 'relative velocity', 'rectilinear'],
    'Motion in a Plane': ['projectile', 'trajectory', 'horizontal range', 'time of flight', 'dot product', 'cross product', 'unit vector', 'centripetal', 'angular velocity', 'river boat', 'rain man'],
    'Laws of Motion': ['newton', 'inertia', 'momentum', 'impulse', 'tension', 'pulley', 'friction', 'coefficient of friction', 'banking of road', 'pseudo force', 'free body', 'wedge'],
    'Work, Energy and Power': ['kinetic energy', 'potential energy', 'work-energy', 'work energy', 'conservative force', 'spring constant', 'collision', 'coefficient of restitution', 'elastic collision', 'inelastic', 'power'],
    'System of Particles and Rotational Motion': ['moment of inertia', 'torque', 'angular momentum', 'centre of mass', 'center of mass', 'rolling', 'gyration', 'parallel axis', 'perpendicular axis', 'rigid body'],
    'Gravitation': ['gravitational', 'escape velocity', 'orbital velocity', 'kepler', 'geostationary', 'surface of the earth', 'acceleration due to gravity', 'gravitational potential', 'satellite', 'universal constant'],
    'Mechanical Properties of Solids': ['young', 'modulus', 'stress', 'strain', 'hooke', 'bulk modulus', 'shear modulus', 'poisson', 'elasticity', 'tensile'],
    'Mechanical Properties of Fluids': ['bernoulli', 'pascal', 'archimedes', 'buoyancy', 'viscosity', 'stokes', 'terminal velocity', 'surface tension', 'capillary', 'reynolds', 'torricelli', 'poiseuille', 'venturimeter'],
    'Thermal Properties of Matter': ['specific heat', 'latent heat', 'calorimetry', 'thermal expansion', 'conduction', 'wien', 'stefan', 'newton cooling', 'blackbody', 'conductivity'],
    'Thermodynamics': ['carnot', 'isothermal', 'adiabatic', 'isobaric', 'isochoric', 'first law', 'second law', 'entropy', 'heat engine', 'refrigerator', 'molar specific heat'],
    'Kinetic Theory': ['rms speed', 'mean free path', 'degrees of freedom', 'equipartition', 'ideal gas', 'maxwell', 'boltzmann', 'kinetic theory'],
    'Oscillations': ['shm', 'simple harmonic', 'pendulum', 'time period', 'phase difference', 'damped', 'resonance', 'oscillation', 'restoring force', 'amplitude'],
    'Waves': ['doppler', 'standing wave', 'stationary wave', 'organ pipe', 'beats', 'harmonic', 'overtone', 'sonometer', 'wavelength', 'progressive wave'],
    'Electric Charges and Fields': ['coulomb', 'electric field', 'dipole', 'gauss', 'electric flux', 'linear charge density', 'surface charge density', 'permittivity'],
    'Electrostatic Potential and Capacitance': ['capacitor', 'capacitance', 'dielectric', 'equipotential', 'electrostatic potential', 'van de graaff', 'parallel plate'],
    'Current Electricity': ['ohm', 'kirchhoff', 'wheatstone', 'meter bridge', 'potentiometer', 'drift velocity', 'resistivity', 'internal resistance', 'emf', 'galvanometer'],
    'Moving Charges and Magnetism': ['biot-savart', 'biot savart', 'ampere', 'lorentz', 'cyclotron', 'solenoid', 'toroid', 'magnetic force', 'moving coil galvanometer', 'shunt'],
    'Magnetism and Matter': ['bar magnet', 'magnetic dipole', 'susceptibility', 'permeability', 'diamagnetic', 'paramagnetic', 'ferromagnetic', 'hysteresis', 'curie', 'dip angle'],
    'Electromagnetic Induction': ['faraday', 'lenz', 'motional emf', 'self inductance', 'mutual inductance', 'eddy current', 'magnetic flux', 'induced emf'],
    'Alternating Current': ['lcr', 'impedance', 'reactance', 'power factor', 'transformer', 'resonant frequency', 'ac circuit', 'rms current', 'phasor'],
    'Electromagnetic Waves': ['displacement current', 'poynting', 'electromagnetic spectrum', 'x-rays', 'microwaves', 'radiation pressure'],
    'Ray Optics and Optical Instruments': ['snell', 'refraction', 'refractive index', 'total internal reflection', 'prism', 'lens maker', 'concave mirror', 'convex lens', 'microscope', 'telescope', 'focal length'],
    'Wave Optics': ['young double slit', 'ydse', 'fringe width', 'interference', 'diffraction', 'polarisation', 'polarization', 'brewster', 'malus', 'huygens', 'coherent'],
    'Dual Nature of Radiation and Matter': ['photoelectric', 'work function', 'threshold frequency', 'stopping potential', 'de broglie', 'photon', 'einstein photoelectric'],
    'Atoms': ['bohr', 'rydberg', 'lyman', 'balmer', 'paschen', 'ionisation energy', 'ionization energy', 'rutherford', 'spectral series'],
    'Nuclei': ['binding energy', 'mass defect', 'radioactive', 'half life', 'half-life', 'decay constant', 'fission', 'fusion', 'packing fraction', 'alpha decay', 'beta decay'],
    'Semiconductor Electronics: Materials, Devices and Simple Circuits': ['p-n junction', 'pn junction', 'diode', 'zener', 'rectifier', 'transistor', 'logic gate', 'nand', 'nor', 'and gate', 'or gate', 'photodiode', 'led', 'depletion']
  },
  Chemistry: {
    'Some Basic Concepts of Chemistry': ['mole', 'molarity', 'molality', 'limiting reagent', 'stoichiometry', 'empirical formula', 'molecular formula', 'avogadro', 'equivalent weight', 'normality'],
    'Structure of Atom': ['quantum number', 'orbital', 'pauli', 'hund', 'aufbau', 'heisenberg', 'bohr radius', 'de broglie', 'photoelectric', 'node', 'radial', 'angular node'],
    'Classification of Elements and Periodicity in Properties': ['ionisation enthalpy', 'ionization energy', 'electron gain enthalpy', 'electronegativity', 'atomic radius', 'ionic radius', 'periodic table', 'isoelectronic'],
    'Chemical Bonding and Molecular Structure': ['hybridisation', 'hybridization', 'vsepr', 'dipole moment', 'molecular orbital', 'bond order', 'hydrogen bond', 'fajan', 'lattice energy', 'sp3', 'sp2'],
    'States of Matter': ['van der waals', 'compressibility factor', 'boyle', 'charles', 'graham', 'effusion', 'diffusion', 'critical temperature', 'viscosity', 'dalton partial pressure'],
    'Thermodynamics': ['enthalpy', 'entropy', 'gibbs', 'hess', 'bond dissociation', 'first law', 'adiabatic', 'spontaneous', 'internal energy', 'calorimeter', 'deltag', 'deltah'],
    'Equilibrium': ['equilibrium', 'rightleftharpoons', 'le chatelier', 'kp', 'kc', 'ksp', 'solubility product', 'buffer', 'henderson', 'ph', 'poh', 'hydrolysis', 'ostwald', 'conjugate acid', 'conjugate base', 'common ion'],
    'Redox Reactions': ['oxidation number', 'oxidation state', 'disproportionation', 'oxidising agent', 'reducing agent', 'redox', 'balancing'],
    'Hydrogen': ['heavy water', 'd2o', 'hydride', 'hydrogen peroxide', 'h2o2', 'hardness of water', 'calgon', 'zeolite', 'syngas'],
    'The s-Block Elements': ['alkali metal', 'alkaline earth', 'solvay', 'plaster of paris', 'gypsum', 'quicklime', 'slaked lime', 'diagonal relationship', 'flame colour'],
    'The p-Block Elements': ['borax', 'diborane', 'silicate', 'silicone', 'allotrope', 'interhalogen', 'xenon', 'noble gas', 'ozone', 'ostwald process', 'contact process', 'haber'],
    'Organic Chemistry - Some Basic Principles and Techniques': ['iupac', 'isomerism', 'inductive effect', 'resonance', 'hyperconjugation', 'carbocation', 'carbanion', 'electrophile', 'nucleophile', 'kjeldahl', 'carius', 'dumas', 'chromatography'],
    'Hydrocarbons': ['alkane', 'alkene', 'alkyne', 'markovnikov', 'ozonolysis', 'wurtz', 'friedel-crafts', 'friedel crafts', 'aromaticity', 'huckel', 'peroxide effect', 'nitration', 'benzene'],
    'Environmental Chemistry': ['smog', 'bod', 'cod', 'eutrophication', 'ozone depletion', 'greenhouse', 'acid rain', 'tropospheric'],
    'The Solid State': ['unit cell', 'fcc', 'bcc', 'hcp', 'packing efficiency', 'bragg', 'schottky', 'frenkel', 'octahedral void', 'tetrahedral void', 'coordination number'],
    'Solutions': ['raoult', 'colligative', 'boiling point elevation', 'freezing point depression', 'osmotic pressure', 'vant hoff', 'henry law', 'vapour pressure', 'vapor pressure', 'azeotrope', 'molality'],
    'Electrochemistry': ['nernst', 'cell reaction', 'electrode potential', 'faraday', 'kohlrausch', 'molar conductivity', 'conductance', 'galvanic', 'daniell', 'fuel cell', 'cathode', 'anode', 'salt bridge'],
    'Chemical Kinetics': ['rate constant', 'order of reaction', 'first order', 'second order', 'zero order', 'half life', 'half-life', 'arrhenius', 'activation energy', 'rate law', 'molecularity'],
    'Surface Chemistry': ['freundlich', 'adsorption', 'colloid', 'tyndall', 'coagulation', 'hardy schulze', 'peptization', 'emulsion', 'zeta potential', 'micelle', 'catalyst'],
    'General Principles and Processes of Isolation of Elements': ['froth floatation', 'roasting', 'calcination', 'ellingham', 'zone refining', 'mond process', 'van arkel', 'hall heroult', 'smelting'],
    'The d & f Block Elements': ['lanthanoid', 'actinoid', 'lanthanide contraction', 'kmno4', 'k2cr2o7', 'magnetic moment', 'spin only', 'transition metal', 'interstitial'],
    'Coordination Compounds': ['werner', 'ligand', 'chelate', 'crystal field', 'cfse', 'spectrochemical', 'ean', 'coordination isomerism', 'optical isomerism', 'jahn teller'],
    'Haloalkanes and Haloarenes': ['sn1', 'sn2', 'wurtz-fittig', 'finkelstein', 'swarts', 'sandmeyer', 'grignard', 'haloform', 'racemic', 'walden inversion'],
    'Alcohols, Phenols and Ethers': ['lucas', 'reimer-tiemann', 'reimer tiemann', 'kolbe', 'williamson', 'esterification', 'phenol', 'picric acid', 'cumene', 'ether'],
    'Aldehydes, Ketones and Carboxylic Acids': ['aldol', 'cannizzaro', 'tollens', 'fehling', 'clemmensen', 'wolff-kishner', 'rosenmund', 'stephen', 'iodoform', 'hell-volhard-zelinsky', 'hvz', 'schiff'],
    'Amines': ['hoffmann', 'gabriel phthalimide', 'carbylamine', 'hinsberg', 'diazonium', 'coupling reaction', 'basicity of amine', 'aniline'],
    'Biomolecules': ['glucose', 'fructose', 'sucrose', 'starch', 'cellulose', 'amino acid', 'zwitterion', 'peptide', 'dna', 'rna', 'vitamin', 'enzyme', 'mutarotation'],
    'Polymers': ['nylon', 'bakelite', 'teflon', 'neoprene', 'buna-s', 'buna-n', 'dacron', 'terylene', 'vulcanisation', 'copolymer', 'biodegradable'],
    'Chemistry in Everyday Life': ['analgesic', 'antibiotic', 'antiseptic', 'disinfectant', 'antihistamine', 'tranquilizer', 'antacid', 'artificial sweetener', 'detergent', 'soap']
  },
  Mathematics: {
    'Sets': ['subset', 'power set', 'venn diagram', 'union', 'intersection', 'cartesian product', 'de morgan', 'symmetric difference', 'cardinality'],
    'Relations and Functions': ['reflexive', 'symmetric', 'transitive', 'equivalence relation', 'injective', 'surjective', 'bijective', 'one-one', 'onto', 'inverse function', 'composite function', 'domain', 'range'],
    'Trigonometric Functions': ['sin', 'cos', 'tan', 'cot', 'sec', 'cosec', 'trigonometric', 'general solution', 'radian', 'compound angle', 'multiple angle'],
    'Complex Numbers and Quadratic Equations': ['complex number', 'argand', 'modulus', 'argument', 'conjugate', 'iota', 'de moivre', 'cube root of unity', 'omega', 'quadratic', 'discriminant', 'roots'],
    'Linear Inequalities': ['inequality', 'inequalities', 'wavy curve', 'modulus inequality'],
    'Permutations and Combinations': ['permutation', 'combination', 'factorial', 'ncr', 'npr', 'circular permutation', 'derangement', 'distribution', 'ways'],
    'Binomial Theorem': ['binomial', 'general term', 'middle term', 'coefficient of x', 'multinomial', 'pascal triangle'],
    'Sequences and Series': ['arithmetic progression', 'geometric progression', 'harmonic progression', 'a.p.', 'g.p.', 'h.p.', 'am-gm', 'sum to n terms', 'infinite series', 'telescoping'],
    'Straight Lines': ['slope', 'intercept', 'collinear', 'concurrent', 'angle bisector', 'foot of perpendicular', 'orthocentre', 'centroid', 'circumcentre', 'incentre', 'family of lines'],
    'Conic Sections': ['circle', 'parabola', 'ellipse', 'hyperbola', 'eccentricity', 'focus', 'directrix', 'latus rectum', 'tangent', 'normal', 'chord of contact', 'asymptote'],
    'Introduction to Three Dimensional Geometry': ['octant', 'distance formula', 'section formula', 'direction cosine', 'direction ratio'],
    'Limits and Derivatives': ['\\lim', 'limit', 'l-hospital', 'continuity', 'differentiability', 'derivative', 'first principle'],
    'Statistics': ['mean', 'median', 'mode', 'variance', 'standard deviation', 'mean deviation'],
    'Probability': ['probability', 'bayes', 'conditional probability', 'independent events', 'bernoulli trial', 'binomial distribution', 'random variable', 'sample space'],
    'Inverse Trigonometric Functions': ['arcsin', 'arccos', 'arctan', 'sin^{-1}', 'cos^{-1}', 'tan^{-1}', 'principal value'],
    'Matrices': ['matrix', 'matrices', 'transpose', 'symmetric matrix', 'skew-symmetric', 'adjoint', 'invertible', 'elementary transformation'],
    'Determinants': ['determinant', 'cramer', 'cofactor', 'minor', 'singular', 'consistent', 'system of linear equations'],
    'Continuity and Differentiability': ['continuous', 'differentiable', 'rolle', 'lagrange', 'mean value theorem', 'chain rule', 'implicit differentiation', 'logarithmic differentiation'],
    'Application of Derivatives': ['rate of change', 'increasing', 'decreasing', 'maxima', 'minima', 'local maximum', 'local minimum', 'tangent and normal', 'subtangent'],
    'Integrals': ['\\int', 'integral', 'integration', 'by parts', 'partial fraction', 'king property', 'definite integral', 'indefinite integral'],
    'Application of Integrals': ['area bounded', 'area under the curve', 'area enclosed', 'area between curves'],
    'Differential Equations': ['differential equation', 'dy/dx', 'order and degree', 'integrating factor', 'homogeneous differential', 'variable separable', 'orthogonal trajectory'],
    'Vector Algebra': ['vector', 'dot product', 'scalar product', 'cross product', 'scalar triple product', 'box product', 'coplanar', 'projection'],
    'Three Dimensional Geometry': ['direction cosines', 'skew lines', 'shortest distance', 'equation of plane', 'angle between planes', 'image of point in plane'],
    'Linear Programming': ['objective function', 'feasible region', 'constraints', 'simplex', 'corner point', 'maximize', 'minimize']
  },
  Biology: {
    'The Living World': ['taxonomy', 'binomial nomenclature', 'taxon', 'herbarium', 'taxonomic hierarchy', 'icbn', 'iczn'],
    'Biological Classification': ['monera', 'protista', 'fungi', 'archaebacteria', 'cyanobacteria', 'mycoplasma', 'viroid', 'prion', 'lichen', 'diatom', 'dinoflagellate'],
    'Plant Kingdom': ['algae', 'bryophyte', 'pteridophyte', 'gymnosperm', 'angiosperm', 'haplontic', 'diplontic', 'marchantia', 'selaginella', 'pinus', 'cycas'],
    'Animal Kingdom': ['porifera', 'coelenterata', 'cnidaria', 'platyhelminthes', 'aschelminthes', 'annelida', 'arthropoda', 'mollusca', 'echinodermata', 'chordata', 'coelom', 'notochord'],
    'Morphology of Flowering Plants': ['phyllotaxy', 'placentation', 'aestivation', 'inflorescence', 'racemose', 'cymose', 'hypogynous', 'epigynous', 'perigynous', 'floral formula'],
    'Anatomy of Flowering Plants': ['xylem', 'phloem', 'vascular bundle', 'cambium', 'meristem', 'collenchyma', 'sclerenchyma', 'parenchyma', 'stomata', 'casparian strip', 'secondary growth'],
    'Structural Organisation in Animals': ['epithelium', 'connective tissue', 'cockroach', 'periplaneta', 'earthworm', 'frog', 'areolar', 'adipose', 'tendon', 'ligament'],
    'Cell: The Unit of Life': ['mitochondria', 'chloroplast', 'golgi', 'endoplasmic reticulum', 'ribosome', 'lysosome', 'plasmid', 'prokaryotic', 'eukaryotic', 'fluid mosaic'],
    'Biomolecules': ['amino acid', 'enzyme', 'michaelis', 'competitive inhibition', 'polysaccharide', 'nucleotide', 'peptide bond', 'glycosidic', 'phosphodiester'],
    'Cell Cycle and Cell Division': ['mitosis', 'meiosis', 'prophase', 'metaphase', 'anaphase', 'telophase', 'crossing over', 'synapsis', 'chiasmata', 'pachytene', 'zygotene', 'interphase'],
    'Transport in Plants': ['water potential', 'osmosis', 'plasmolysis', 'transpiration', 'guttation', 'root pressure', 'imbibition', 'apoplast', 'symplast'],
    'Mineral Nutrition': ['nitrogen fixation', 'rhizobium', 'leghaemoglobin', 'hydroponics', 'macronutrient', 'micronutrient', 'chlorosis', 'necrosis', 'nitrification'],
    'Photosynthesis in Higher Plants': ['calvin cycle', 'c3', 'c4', 'hatch and slack', 'kranz anatomy', 'photosystem', 'photophosphorylation', 'rubisco', 'chemiosmotic'],
    'Respiration in Plants': ['glycolysis', 'krebs cycle', 'tca cycle', 'electron transport', 'fermentation', 'respiratory quotient', 'atp synthase', 'oxidative phosphorylation'],
    'Plant Growth and Development': ['auxin', 'gibberellin', 'cytokinin', 'abscisic acid', 'ethylene', 'photoperiodism', 'vernalisation', 'apical dominance', 'bolting'],
    'Digestion and Absorption': ['salivary amylase', 'pepsin', 'trypsin', 'bile', 'chylomicron', 'villi', 'peristalsis', 'succus entericus', 'pancreatic'],
    'Breathing and Exchange of Gases': ['tidal volume', 'vital capacity', 'residual volume', 'spirometer', 'oxyhaemoglobin', 'bohr effect', 'alveoli', 'diaphragm'],
    'Body Fluids and Circulation': ['ecg', 'cardiac cycle', 'sa node', 'av node', 'purkinje', 'erythroblastosis', 'abo blood', 'platelet', 'fibrinogen', 'double circulation'],
    'Excretory Products and their Elimination': ['nephron', 'glomerular filtration', 'loop of henle', 'jga', 'renin', 'angiotensin', 'aldosterone', 'adh', 'vasopressin', 'ureotelic', 'uricotelic'],
    'Locomotion and Movement': ['sarcomere', 'actin', 'myosin', 'troponin', 'tropomyosin', 'sliding filament', 'synovial joint', 'ball and socket', 'hinge joint', 'osteoporosis'],
    'Neural Control and Coordination': ['neuron', 'synapse', 'action potential', 'depolarisation', 'repolarisation', 'myelin', 'cerebellum', 'hypothalamus', 'cochlea', 'retina', 'rhodopsin'],
    'Chemical Coordination and Integration': ['pituitary', 'thyroid', 'adrenal', 'pancreas', 'insulin', 'glucagon', 'parathyroid', 'calcitonin', 'oxytocin', 'cortisol', 'melatonin'],
    'Reproduction in Organisms': ['vegetative propagation', 'binary fission', 'budding', 'zoospore', 'conidia', 'oestrus', 'menstrual'],
    'Sexual Reproduction in Flowering Plants': ['microsporogenesis', 'megasporogenesis', 'embryo sac', 'double fertilisation', 'triple fusion', 'endosperm', 'apomixis', 'polyembryony', 'geitonogamy'],
    'Human Reproduction': ['spermatogenesis', 'oogenesis', 'graafian follicle', 'corpus luteum', 'lh surge', 'placenta', 'blastocyst', 'implantation', 'parturition', 'colostrum'],
    'Reproductive Health': ['amniocentesis', 'iud', 'copper-t', 'ivf', 'zift', 'gift', 'icsi', 'mtps', 'tubectomy', 'vasectomy'],
    'Principles of Inheritance and Variation': ['mendel', 'monohybrid', 'dihybrid', 'incomplete dominance', 'codominance', 'pleiotropy', 'polygenic', 'linkage', 'sex-linked', 'haemophilia', 'down syndrome', 'turner', 'klinefelter'],
    'Molecular Basis of Inheritance': ['dna replication', 'transcription', 'translation', 'lac operon', 'okazaki', 'codon', 'genetic code', 'central dogma', 'dna fingerprinting', 'vntr', 'hershey'],
    'Evolution': ['hardy-weinberg', 'hardy weinberg', 'natural selection', 'homologous', 'analogous', 'adaptive radiation', 'genetic drift', 'founder effect', 'miller'],
    'Human Health and Disease': ['malaria', 'plasmodium', 'typhoid', 'widal', 'aids', 'hiv', 'elisa', 'immunoglobulin', 'igg', 'iga', 'ige', 'interferon', 'oncogene', 'opioid', 'cannabinoid'],
    'Strategies for Enhancement in Food Production': ['inbreeding', 'outcrossing', 'moet', 'biofortification', 'single cell protein', 'totipotency', 'somaclonal'],
    'Microbes in Human Welfare': ['biogas', 'methanogen', 'bod', 'activated sludge', 'cyclosporin', 'statin', 'streptokinase', 'bt toxin', 'baculovirus'],
    'Biotechnology: Principles and Processes': ['restriction enzyme', 'ecori', 'pbr322', 'plasmid', 'pcr', 'taq polymerase', 'gel electrophoresis', 'bioreactor', 'palindrome'],
    'Biotechnology and its Applications': ['bt cotton', 'cry1ac', 'rna interference', 'rnai', 'gene therapy', 'ada deficiency', 'humulin', 'transgenic', 'biopiracy'],
    'Organisms and Populations': ['mutualism', 'commensalism', 'parasitism', 'amensalism', 'predation', 'logistic growth', 'exponential growth', 'carrying capacity', 'age pyramid'],
    'Ecosystem': ['trophic level', 'food chain', 'food web', 'ecological pyramid', 'primary productivity', 'gpp', 'npp', 'ecological succession', 'hydrarch', 'xerarch', 'phosphorus cycle'],
    'Biodiversity and Conservation': ['species-area', 'hotspot', 'in-situ', 'ex-situ', 'red data book', 'iucn', 'ramsar', 'sacred grove', 'endemism'],
    'Environmental Issues': ['eutrophication', 'biomagnification', 'ozone depletion', 'montreal protocol', 'electrostatic precipitator', 'catalytic converter', 'jhum cultivation', 'chipko']
  }
};

/**
 * Normalizes raw question text + LaTeX into clean lowercase searchable text.
 */
function buildSearchableText(text = '', subText = '', options = []) {
  const optText = Array.isArray(options)
    ? options.map(o => (typeof o === 'string' ? o : o?.text || '')).join(' ')
    : '';
  const combined = `${text || ''} ${subText || ''} ${optText}`
    .replace(/\\rightleftharpoons|\\leftrightharpoons|\\rightleftarrows/g, ' equilibrium rightleftharpoons ')
    .replace(/\\int|\\iint|\\oint/g, ' integral integration \\int ')
    .replace(/\\lim/g, ' limit \\lim ')
    .replace(/\\sum/g, ' sum series \\sum ')
    .replace(/\\Delta\s*G/gi, ' deltag gibbs ')
    .replace(/\\Delta\s*H/gi, ' deltah enthalpy ')
    .replace(/K_\{?sp\}?/gi, ' ksp solubility product equilibrium ')
    .replace(/K_\{?[pcab]\}?/gi, ' kp kc equilibrium ')
    .replace(/E\^?\{?0|\\circ\}?/g, ' electrode potential nernst ')
    .replace(/[\${}\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  return combined.trim();
}

function tokenize(str) {
  return (str.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)?/g) || [])
    .filter(w => w.length >= 2 && !COMMON_STOP_WORDS.has(w));
}

/**
 * Estimates difficulty level ('Easy' | 'Medium' | 'Hard') from exam pattern & question complexity.
 */
function estimateDifficultyLevel({ text = '', subText = '', examPattern = 'JEE Main', questionPattern = 'MCQ' }) {
  const full = `${text || ''} ${subText || ''}`;
  const lower = full.toLowerCase();

  let score = 0;

  // Exam pattern baseline
  if (examPattern === 'JEE Advanced') score += 2.2;
  else if (examPattern === 'JEE Main') score += 1.0;
  else if (examPattern === 'NEET') score += 0.4;

  if (questionPattern === 'NUMERICAL') score += 0.6;

  // Formula / math density
  const mathBlocks = (full.match(/\$[^$]+\$/g) || []).length;
  if (mathBlocks >= 4) score += 1.4;
  else if (mathBlocks >= 2) score += 0.7;

  // Advanced mathematical operators
  if (/\\(?:int|sum|prod|lim|begin\{(?:matrix|pmatrix|bmatrix|aligned|cases)\})/.test(full)) {
    score += 1.0;
  }

  // Multi-step / multi-concept wording
  const hardSignals = [
    'simultaneously', 'respectively', 'maximum', 'minimum', 'ratio of', 'graph',
    'assertion', 'reason', 'statement', 'incorrect', 'correct order', 'match the',
    'in terms of', 'at equilibrium', 'total pressure', 'effective', 'net'
  ];
  const hardMatches = hardSignals.filter(sig => lower.includes(sig)).length;
  score += Math.min(1.8, hardMatches * 0.45);

  // Length / reading complexity
  if (full.length > 260) score += 0.8;
  else if (full.length < 90 && mathBlocks <= 1) score -= 0.7;

  if (score >= 3.4) return 'Hard';
  if (score >= 1.5) return 'Medium';
  return 'Easy';
}

/**
 * Primary Layer 1 Client-Side Classifier (0ms, 0 Gemini tokens).
 * Always returns a valid { chapter, subtopic, level, confidence, source: 'local' }
 * constrained strictly to NCERT_CHAPTERS[subject] and NCERT_SUBTOPICS[subject][chapter].
 */
export function classifyQuestionLocally({
  subject = 'Physics',
  examPattern = 'JEE Main',
  questionPattern = 'MCQ',
  text = '',
  subText = '',
  options = []
}) {
  const chapters = NCERT_CHAPTERS[subject] || [];
  if (chapters.length === 0) {
    return {
      chapter: '',
      subtopic: '',
      level: estimateDifficultyLevel({ text, subText, examPattern, questionPattern }),
      confidence: 0,
      source: 'local'
    };
  }

  const searchable = buildSearchableText(text, subText, options);
  const qTokens = new Set(tokenize(searchable));
  const domainMap = CHAPTER_DOMAIN_SIGNALS[subject] || {};

  // Build token frequency across all chapters+subtopics in this subject for specificity weighting
  const tokenDocFreq = {};
  chapters.forEach((ch) => {
    const subtopics = getSubtopics(subject, ch);
    const chTokens = new Set([
      ...tokenize(ch),
      ...subtopics.flatMap(st => tokenize(st)),
      ...(domainMap[ch] || []).flatMap(kw => tokenize(kw))
    ]);
    chTokens.forEach((t) => {
      tokenDocFreq[t] = (tokenDocFreq[t] || 0) + 1;
    });
  });

  let bestChapter = chapters[0];
  let bestChapterScore = -1;
  let bestSubtopic = '';

  chapters.forEach((ch) => {
    let chScore = 0;

    // 1. Direct chapter title match
    const chLower = ch.toLowerCase();
    if (searchable.includes(chLower)) {
      chScore += 12;
    }
    tokenize(ch).forEach((t) => {
      if (qTokens.has(t)) {
        const rarity = 1 / Math.max(1, tokenDocFreq[t] || 1);
        chScore += 2.5 + rarity * 4;
      }
    });

    // 2. Domain keyword & formula signal boosts
    const signals = domainMap[ch] || [];
    signals.forEach((sig) => {
      const sigLower = sig.toLowerCase();
      if (sigLower.includes(' ') || sigLower.includes('-') || sigLower.startsWith('\\')) {
        if (searchable.includes(sigLower)) {
          chScore += 8.5;
        }
      } else if (qTokens.has(sigLower) || searchable.includes(sigLower)) {
        const rarity = 1 / Math.max(1, tokenDocFreq[sigLower] || 1);
        chScore += 4.5 + rarity * 4;
      }
    });

    // 3. Score every subtopic inside this chapter
    const subtopics = getSubtopics(subject, ch);
    let topSub = '';
    let topSubScore = 0;

    subtopics.forEach((st) => {
      let stScore = 0;
      const stLower = st.toLowerCase();
      if (searchable.includes(stLower)) {
        stScore += 15;
      }
      const stTokens = tokenize(st);
      stTokens.forEach((t) => {
        if (qTokens.has(t)) {
          const rarity = 1 / Math.max(1, tokenDocFreq[t] || 1);
          stScore += 1.5 + rarity * 4.5;
        }
      });

      if (stScore > topSubScore) {
        topSubScore = stScore;
        topSub = st;
      }
    });

    // Fold best subtopic signal into chapter score
    chScore += topSubScore * 0.75;

    if (chScore > bestChapterScore) {
      bestChapterScore = chScore;
      bestChapter = ch;
      bestSubtopic = topSubScore >= 2.5 ? topSub : (subtopics[0] || '');
    }
  });

  const level = estimateDifficultyLevel({ text, subText, examPattern, questionPattern });
  const confidence = bestChapterScore > 0 ? Math.min(0.98, Number((bestChapterScore / 20).toFixed(2))) : 0;

  return {
    chapter: bestChapter,
    subtopic: bestSubtopic,
    level,
    confidence,
    source: 'local'
  };
}
