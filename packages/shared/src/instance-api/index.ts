// `@aleph/shared/instance-api`: the instance's API, written once. The package's main entry
// never imports this folder, so the app's window carries no schema library.

export * from './client.js'
export * from './errors.js'
export * from './openapi.js'
export * from './routes.js'
export * from './schemas.js'
