// Look only at values selected together. A later statement may need to
// recheck authority, the clock or transaction state. Never autofix a choice.
const advice = 'Repeated condition. Check whether related values should be selected in one branch.';

function create(context) {
  function check(values) {
    const tests = new Set();
    for (const choice of values) {
      if (choice?.type !== 'ConditionalExpression') continue;
      const tokens = context.sourceCode.getTokens(choice.test);
      const key = JSON.stringify(tokens.map(token => token.value));
      if (tests.has(key)) {
        context.report({ node: choice.test, messageId: 'paired' });
      }
      tests.add(key);
    }
  }

  function checkDeclarations(block) {
    let previous;
    for (const statement of block.body) {
      if (statement.type !== 'VariableDeclaration') {
        previous = undefined;
        continue;
      }
      const choices = statement.declarations.map(declaration => declaration.init);
      check([previous, ...choices]);
      previous = choices.at(-1);
    }
  }

  return {
    CallExpression: node => check(node.arguments),
    NewExpression: node => check(node.arguments),
    ArrayExpression: node => check(node.elements),
    ObjectExpression: node => check(node.properties.map(property => property.value)),
    Program: checkDeclarations,
    BlockStatement: checkDeclarations,
  };
}

const relatedChoices = {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: { paired: advice },
  },
  create,
};

export { advice, relatedChoices };
