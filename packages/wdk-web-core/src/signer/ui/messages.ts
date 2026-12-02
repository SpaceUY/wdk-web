import type { Locale } from '../../protocol/index.js'
import type { ErrorKind, ResultStatus } from '../ui-port.js'
import { counted, type PluralForms } from './format.js'

export type WorkingStep = 'create' | 'open' | 'send' | 'sign'

// The single catalog of the signer: the screens and the default presenter
// read their wording from here.
export type Messages = {
  requestedBy: string
  walletName: string
  network: string
  safe: string
  calls: string
  maxFee: string
  confirmTitle: string
  confirmButton: string
  signTitle: string
  message: string
  createTitle: string
  createButton: string
  cancel: string
  unsupportedTitle: string
  working: Record<WorkingStep, { title: string; detail: string }>
  results: Record<ResultStatus, string>
  errorTitle: string
  errors: Record<ErrorKind, string>
  revealTitle: string
  revealWarning: string
  revealButton: string
  phraseTitle: string
  phraseWarning: string
  phraseExpires: (minutes: bigint, tag: string) => string
  doneButton: string
  labels: {
    to: string
    token: string
    spender: string
    vault: string
    receiver: string
    owner: string
    controller: string
    shares: string
    amount: string
    nativeValue: string
  }
  rawUnits: (count: bigint, tag: string) => string
  describe: {
    sendAsset: (money: string) => string
    sendOther: (rawAmount: bigint, tag: string) => string
    allowAsset: (spender: string, money: string) => string
    allowOther: (spender: string, rawAmount: bigint, tag: string) => string
    deposit: (rawAmount: bigint, tag: string) => string
    redeem: (shares: bigint, tag: string) => string
    requestRedeem: (shares: bigint, tag: string) => string
  }
}

const EN_UNITS: PluralForms = { one: 'raw unit', other: 'raw units' }
const EN_SHARES: PluralForms = { one: 'vault share', other: 'vault shares' }
const EN_MINUTES: PluralForms = { one: 'minute', other: 'minutes' }
const ES_UNITS: PluralForms = {
  one: 'unidad base',
  other: 'unidades base',
  many: 'de unidades base',
}
const ES_SHARES: PluralForms = {
  one: 'participación',
  other: 'participaciones',
  many: 'de participaciones',
}
const ES_MINUTES: PluralForms = {
  one: 'minuto',
  other: 'minutos',
  many: 'de minutos',
}
const PT_UNITS: PluralForms = {
  one: 'unidade base',
  other: 'unidades base',
  many: 'de unidades base',
}
const PT_SHARES: PluralForms = {
  one: 'cota',
  other: 'cotas',
  many: 'de cotas',
}
const PT_MINUTES: PluralForms = {
  one: 'minuto',
  other: 'minutos',
  many: 'de minutos',
}

const en: Messages = {
  requestedBy: 'Requested by',
  walletName: 'Wallet name',
  network: 'Network',
  safe: 'Safe',
  calls: 'Calls',
  maxFee: 'Max network fee',
  confirmTitle: 'Confirm transaction',
  confirmButton: 'Confirm with passkey',
  signTitle: 'Sign message',
  message: 'Message',
  createTitle: 'Create your wallet',
  createButton: 'Create with passkey',
  cancel: 'Cancel',
  unsupportedTitle: 'Passkeys are not supported here',
  working: {
    create: {
      title: 'Creating your wallet',
      detail: 'Confirm with your passkey',
    },
    open: {
      title: 'Opening your wallet',
      detail: 'Confirm with your passkey',
    },
    send: {
      title: 'Sending your transaction',
      detail: 'This can take a moment',
    },
    sign: {
      title: 'Signing your message',
      detail: 'Confirm with your passkey',
    },
  },
  results: {
    created: 'Wallet created',
    sent: 'Transaction sent',
    confirmed: 'Transaction confirmed',
    failed: 'Transaction failed',
    timeout: 'Still waiting for confirmation',
    signed: 'Message signed',
  },
  errorTitle: 'Something went wrong',
  errors: {
    generic: 'Something went wrong. Try again.',
    'wrong-wallet': 'This passkey does not open this wallet.',
    unsupported: 'This browser cannot protect a wallet with a passkey.',
    'session-expired': 'Your session expired. Sign in again.',
    'no-backup': 'We could not find a backup of this wallet.',
    denied: 'This transaction is not allowed.',
    misconfigured: 'This signer is not configured correctly. Try again later.',
  },
  revealTitle: 'Show your recovery phrase',
  revealWarning:
    'Anyone with these words can take everything in your wallet. Make sure nobody is watching and never share them.',
  revealButton: 'Show recovery phrase',
  phraseTitle: 'Your recovery phrase',
  phraseWarning:
    'Write these words down in order and keep them offline. Never take a screenshot or type them anywhere.',
  phraseExpires: (minutes, tag) =>
    `This screen closes in ${counted(minutes, tag, EN_MINUTES)}`,
  doneButton: 'I wrote them down',
  labels: {
    to: 'To',
    token: 'Token',
    spender: 'Spender',
    vault: 'Vault',
    receiver: 'Receiver',
    owner: 'Owner',
    controller: 'Controller',
    shares: 'Shares',
    amount: 'Amount',
    nativeValue: 'Native value (wei)',
  },
  rawUnits: (count, tag) => counted(count, tag, EN_UNITS),
  describe: {
    sendAsset: (money) => `Send ${money}`,
    sendOther: (rawAmount, tag) =>
      `Send ${counted(rawAmount, tag, EN_UNITS)} of another token`,
    allowAsset: (spender, money) => `Allow ${spender} to use ${money}`,
    allowOther: (spender, rawAmount, tag) =>
      `Allow ${spender} to use ${counted(rawAmount, tag, EN_UNITS)} of another token`,
    deposit: (rawAmount, tag) =>
      `Deposit ${counted(rawAmount, tag, EN_UNITS)} of the vault's asset`,
    redeem: (shares, tag) => `Withdraw ${counted(shares, tag, EN_SHARES)}`,
    requestRedeem: (shares, tag) =>
      `Request withdrawal of ${counted(shares, tag, EN_SHARES)}`,
  },
}

const es: Messages = {
  requestedBy: 'Solicitado por',
  walletName: 'Nombre de la billetera',
  network: 'Red',
  safe: 'Safe',
  calls: 'Operaciones',
  maxFee: 'Comisión de red máxima',
  confirmTitle: 'Confirma la transacción',
  confirmButton: 'Confirmar con passkey',
  signTitle: 'Firma el mensaje',
  message: 'Mensaje',
  createTitle: 'Crea tu billetera',
  createButton: 'Crear con passkey',
  cancel: 'Cancelar',
  unsupportedTitle: 'No se pueden usar passkeys aquí',
  working: {
    create: {
      title: 'Creando tu billetera',
      detail: 'Confirma con tu passkey',
    },
    open: {
      title: 'Abriendo tu billetera',
      detail: 'Confirma con tu passkey',
    },
    send: {
      title: 'Enviando tu transacción',
      detail: 'Esto puede tardar un momento',
    },
    sign: {
      title: 'Firmando tu mensaje',
      detail: 'Confirma con tu passkey',
    },
  },
  results: {
    created: 'Billetera creada',
    sent: 'Transacción enviada',
    confirmed: 'Transacción confirmada',
    failed: 'La transacción falló',
    timeout: 'Seguimos esperando la confirmación',
    signed: 'Mensaje firmado',
  },
  errorTitle: 'Algo salió mal',
  errors: {
    generic: 'Algo salió mal. Inténtalo de nuevo.',
    'wrong-wallet': 'Esta passkey no abre esta billetera.',
    unsupported:
      'Este navegador no puede proteger una billetera con una passkey.',
    'session-expired': 'Tu sesión expiró. Inicia sesión de nuevo.',
    'no-backup': 'No encontramos un respaldo de esta billetera.',
    denied: 'Esta transacción no está permitida.',
    misconfigured:
      'Este firmador no está configurado correctamente. Inténtalo más tarde.',
  },
  revealTitle: 'Muestra tu frase de recuperación',
  revealWarning:
    'Quien tenga estas palabras puede llevarse todo lo que hay en tu billetera. Asegúrate de que nadie esté mirando y nunca las compartas.',
  revealButton: 'Mostrar frase de recuperación',
  phraseTitle: 'Tu frase de recuperación',
  phraseWarning:
    'Anota estas palabras en orden y guárdalas sin conexión. Nunca captures la pantalla ni las escribas en otro lugar.',
  phraseExpires: (minutes, tag) =>
    `Esta pantalla se cierra en ${counted(minutes, tag, ES_MINUTES)}`,
  doneButton: 'Ya las anoté',
  labels: {
    to: 'Para',
    token: 'Token',
    spender: 'Autorizado',
    vault: 'Bóveda',
    receiver: 'Receptor',
    owner: 'Propietario',
    controller: 'Controlador',
    shares: 'Participaciones',
    amount: 'Cantidad',
    nativeValue: 'Valor nativo (wei)',
  },
  rawUnits: (count, tag) => counted(count, tag, ES_UNITS),
  describe: {
    sendAsset: (money) => `Enviar ${money}`,
    sendOther: (rawAmount, tag) =>
      `Enviar ${counted(rawAmount, tag, ES_UNITS)} de otro token`,
    allowAsset: (spender, money) => `Permitir que ${spender} use ${money}`,
    allowOther: (spender, rawAmount, tag) =>
      `Permitir que ${spender} use ${counted(rawAmount, tag, ES_UNITS)} de otro token`,
    deposit: (rawAmount, tag) =>
      `Depositar ${counted(rawAmount, tag, ES_UNITS)} del activo de la bóveda`,
    redeem: (shares, tag) =>
      `Retirar ${counted(shares, tag, ES_SHARES)} de la bóveda`,
    requestRedeem: (shares, tag) =>
      `Solicitar el retiro de ${counted(shares, tag, ES_SHARES)} de la bóveda`,
  },
}

const pt: Messages = {
  requestedBy: 'Solicitado por',
  walletName: 'Nome da carteira',
  network: 'Rede',
  safe: 'Safe',
  calls: 'Operações',
  maxFee: 'Taxa de rede máxima',
  confirmTitle: 'Confirme a transação',
  confirmButton: 'Confirmar com passkey',
  signTitle: 'Assine a mensagem',
  message: 'Mensagem',
  createTitle: 'Crie sua carteira',
  createButton: 'Criar com passkey',
  cancel: 'Cancelar',
  unsupportedTitle: 'Não é possível usar passkeys aqui',
  working: {
    create: {
      title: 'Criando sua carteira',
      detail: 'Confirme com sua passkey',
    },
    open: {
      title: 'Abrindo sua carteira',
      detail: 'Confirme com sua passkey',
    },
    send: {
      title: 'Enviando sua transação',
      detail: 'Isso pode levar um momento',
    },
    sign: {
      title: 'Assinando sua mensagem',
      detail: 'Confirme com sua passkey',
    },
  },
  results: {
    created: 'Carteira criada',
    sent: 'Transação enviada',
    confirmed: 'Transação confirmada',
    failed: 'A transação falhou',
    timeout: 'Ainda aguardando a confirmação',
    signed: 'Mensagem assinada',
  },
  errorTitle: 'Algo deu errado',
  errors: {
    generic: 'Algo deu errado. Tente novamente.',
    'wrong-wallet': 'Esta passkey não abre esta carteira.',
    unsupported:
      'Este navegador não consegue proteger uma carteira com uma passkey.',
    'session-expired': 'Sua sessão expirou. Entre novamente.',
    'no-backup': 'Não encontramos um backup desta carteira.',
    denied: 'Esta transação não é permitida.',
    misconfigured:
      'Este assinador não está configurado corretamente. Tente novamente mais tarde.',
  },
  revealTitle: 'Mostre sua frase de recuperação',
  revealWarning:
    'Quem tiver estas palavras pode levar tudo o que está na sua carteira. Confirme que ninguém está olhando e nunca as compartilhe.',
  revealButton: 'Mostrar frase de recuperação',
  phraseTitle: 'Sua frase de recuperação',
  phraseWarning:
    'Anote estas palavras em ordem e guarde-as offline. Nunca faça captura de tela nem as digite em outro lugar.',
  phraseExpires: (minutes, tag) =>
    `Esta tela fecha em ${counted(minutes, tag, PT_MINUTES)}`,
  doneButton: 'Já anotei',
  labels: {
    to: 'Para',
    token: 'Token',
    spender: 'Autorizado',
    vault: 'Cofre',
    receiver: 'Destinatário',
    owner: 'Proprietário',
    controller: 'Controlador',
    shares: 'Cotas',
    amount: 'Quantidade',
    nativeValue: 'Valor nativo (wei)',
  },
  rawUnits: (count, tag) => counted(count, tag, PT_UNITS),
  describe: {
    sendAsset: (money) => `Enviar ${money}`,
    sendOther: (rawAmount, tag) =>
      `Enviar ${counted(rawAmount, tag, PT_UNITS)} de outro token`,
    allowAsset: (spender, money) => `Permitir que ${spender} use ${money}`,
    allowOther: (spender, rawAmount, tag) =>
      `Permitir que ${spender} use ${counted(rawAmount, tag, PT_UNITS)} de outro token`,
    deposit: (rawAmount, tag) =>
      `Depositar ${counted(rawAmount, tag, PT_UNITS)} do ativo do cofre`,
    redeem: (shares, tag) =>
      `Resgatar ${counted(shares, tag, PT_SHARES)} do cofre`,
    requestRedeem: (shares, tag) =>
      `Solicitar o resgate de ${counted(shares, tag, PT_SHARES)} do cofre`,
  },
}

export const MESSAGES: Record<Locale, Messages> = { en, es, pt }
