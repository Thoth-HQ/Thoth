import { createContext, useContext } from 'react'

const DemoModeContext = createContext(false)
export const DemoModeProvider = DemoModeContext.Provider
export const useIsDemo = () => useContext(DemoModeContext)
