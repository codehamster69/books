// ipcRenderer.send(...)
export enum IPC_MESSAGES {
  OPEN_MENU = 'open-menu',
  OPEN_SETTINGS = 'open-settings',
  OPEN_EXTERNAL = 'open-external',
  SHOW_ITEM_IN_FOLDER = 'show-item-in-folder',
  RELOAD_MAIN_WINDOW = 'reload-main-window',
  MINIMIZE_MAIN_WINDOW = 'minimize-main-window',
  MAXIMIZE_MAIN_WINDOW = 'maximize-main-window',
  ISMAXIMIZED_MAIN_WINDOW = 'ismaximized-main-window',
  ISMAXIMIZED_RESULT = 'ismaximized-result',
  ISFULLSCREEN_MAIN_WINDOW = 'isfullscreen-main-window',
  ISFULLSCREEN_RESULT = 'isfullscreen-result',
  CLOSE_MAIN_WINDOW = 'close-main-window',
}

// ipcRenderer.invoke(...)
export enum IPC_ACTIONS {
  GET_OPEN_FILEPATH = 'open-dialog',
  GET_SAVE_FILEPATH = 'save-dialog',
  GET_DIALOG_RESPONSE = 'show-message-box',
  GET_ENV = 'get-env',
  SAVE_HTML_AS_PDF = 'save-html-as-pdf',
  PRINT_HTML_DOCUMENT = 'print-html-document',
  SAVE_DATA = 'save-data',
  SHOW_ERROR = 'show-error',
  SEND_ERROR = 'send-error',
  GET_LANGUAGE_MAP = 'get-language-map',
  CHECK_FOR_UPDATES = 'check-for-updates',
  CHECK_DB_ACCESS = 'check-db-access',
  SELECT_FILE = 'select-file',
  SELECT_BUSY_DATA = 'select-busy-data',
  LIST_DOWNLOADS = 'list-downloads',
  READ_DOWNLOAD = 'read-download',
  GET_CREDS = 'get-creds',
  GET_DB_LIST = 'get-db-list',
  GET_TEMPLATES = 'get-templates',
  INIT_SHEDULER = 'init-scheduler',
  DELETE_FILE = 'delete-file',
  GET_DB_DEFAULT_PATH = 'get-db-default-path',
  // Database messages
  DB_CREATE = 'db-create',
  DB_CONNECT = 'db-connect',
  LIST_BACKUPS = 'list-backups',
  BACK_UP_NOW = 'back-up-now',
  RESTORE_BACKUP = 'restore-backup',
  OPEN_BACKUP_FOLDER = 'open-backup-folder',
  // Copies in Google Drive or a second folder
  OFFSITE = 'offsite',
  DB_CALL = 'db-call',
  DB_BESPOKE = 'db-bespoke',
  DB_AUTH = 'db-auth',
  DB_SCHEMA = 'db-schema',
  // Licence
  GET_LICENCE_STATUS = 'get-licence-status',
  ACTIVATE_LICENCE = 'activate-licence',
  REMOVE_LICENCE = 'remove-licence',
  LOOKUP_GSTIN = 'lookup-gstin',
  // Sending documents
  GET_SMTP_SETTINGS = 'get-smtp-settings',
  SAVE_SMTP_SETTINGS = 'save-smtp-settings',
  TEST_SMTP = 'test-smtp',
  SEND_EMAIL = 'send-email',
  SAVE_SHARE_PDF = 'save-share-pdf',
  // E-invoice API with the user's own GSP or IRP access
  GET_IRP_SETTINGS = 'get-irp-settings',
  SAVE_IRP_SETTINGS = 'save-irp-settings',
  REMOVE_IRP_SETTINGS = 'remove-irp-settings',
  IRP_ACTION = 'irp-action',
  // Sharing a company over the LAN
  LAN_STATUS = 'lan-status',
  LAN_START_SHARING = 'lan-start-sharing',
  LAN_STOP_SHARING = 'lan-stop-sharing',
  LAN_NEW_CODE = 'lan-new-code',
  LAN_ADD_CONNECTION = 'lan-add-connection',
  LAN_REMOVE_CONNECTION = 'lan-remove-connection',
}

// ipcMain.send(...)
export enum IPC_CHANNELS {
  LOG_MAIN_PROCESS_ERROR = 'main-process-error',
  CONSOLE_LOG = 'console-log',
  LAN_CHANGES = 'lan-changes',
  SHOW_ABOUT = 'show-about',
}

export enum DB_CONN_FAILURE {
  INVALID_FILE = 'invalid-file',
  CANT_OPEN = 'cant-open',
  CANT_CONNECT = 'cant-connect',
}

// events
export enum CUSTOM_EVENTS {
  MAIN_PROCESS_ERROR = 'main-process-error',
  LOG_UNEXPECTED = 'log-unexpected',
}
