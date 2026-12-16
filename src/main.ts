import { createApi } from './adapters/in/http.js'

const api = createApi()
api.listen(3001, '127.0.0.1', () => console.log('API listening on http://127.0.0.1:3001'))
