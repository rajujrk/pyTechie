import type * as React from 'react'

// @types/react 19 removed the global JSX namespace; restore the alias used for component return types.
declare global {
  namespace JSX {
    type Element = React.JSX.Element
  }
}

export {}
