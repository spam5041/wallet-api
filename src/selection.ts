import {
  GraphQLIncludeDirective,
  GraphQLSkipDirective,
  getDirectiveValues,
  Kind,
  type GraphQLResolveInfo,
  type SelectionSetNode,
} from 'graphql';

// Only User and Account expose these relation names. Follow aliases and
// fragments using schema field names, without expanding repeated spreads.
export function userSelection(info: GraphQLResolveInfo) {
  const fields = { accounts: false, transactions: false, monthlyStats: false };
  const seen = new Set<string>();
  function walk(set?: SelectionSetNode) {
    if (!set) return;
    for (const node of set.selections) {
      if (
        getDirectiveValues(GraphQLSkipDirective, node, info.variableValues)
          ?.if === true ||
        getDirectiveValues(GraphQLIncludeDirective, node, info.variableValues)
          ?.if === false
      )
        continue;
      if (node.kind === Kind.FRAGMENT_SPREAD) {
        const name = node.name.value;
        if (!seen.has(name)) {
          seen.add(name);
          walk(info.fragments[name]?.selectionSet);
        }
        continue;
      }
      if (node.kind === Kind.FIELD) {
        const name = node.name.value;
        if (
          name === 'accounts' ||
          name === 'transactions' ||
          name === 'monthlyStats'
        )
          fields[name] = true;
      }
      walk(node.selectionSet);
    }
  }
  for (const field of info.fieldNodes) walk(field.selectionSet);
  return fields;
}
