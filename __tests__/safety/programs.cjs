/** Programs a test may start: they only read the repository or describe the system, and know no network. */
const LOCAL = ['grep', 'rg', 'find', 'sort', 'true', 'getconf', 'ldd']
const LOCAL_GIT = ['grep', 'ls-files']

const isLocal = ([program, argument]) => LOCAL.includes(program) || (program === 'git' && LOCAL_GIT.includes(argument))

/** A whole shell line: every part of it must be one of the programs above. */
function isLocalCommand(command) {
  if (typeof command !== 'string' || /`|\$\(|<\(|>\(/.test(command)) return false
  const plain = command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, 'x').replace(/\d?>&\d/g, ' ')
  // `find -exec` would start a program that is not looked at here
  if (/\s-(exec|ok)/.test(plain)) return false
  const parts = plain.split(/[|;&\n]+/).map((part) => part.trim()).filter(Boolean)
  return parts.length > 0 && parts.every((part) => isLocal(part.split(/\s+/)))
}

const isLocalFile = (file, args) =>
  Array.isArray(args) && !args.some((argument) => /^-(exec|ok)/.test(argument)) && isLocal([file, args[0]])

module.exports = { isLocalCommand, isLocalFile }
