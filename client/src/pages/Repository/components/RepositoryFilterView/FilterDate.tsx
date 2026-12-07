/**
 * FilterDate
 *
 * This component renders date input fields used in RepositoryFilterView component.
 */
import React from 'react';
import { Box, Typography } from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import { useRepositoryStore } from '../../../../store';
import ReactDatePicker from 'react-datepicker';
import 'react-datepicker/dist/react-datepicker.css';
import '../../../../global/datepicker.css';
import parseISO from 'date-fns/parseISO';
import { HOME_ROUTES } from '../../../../constants';

// react-datepicker ships CommonJS; the bundler can surface the module namespace as the
// default export, so normalize to the component itself before using it in JSX.
const DatePicker = (ReactDatePicker as unknown as { default?: typeof ReactDatePicker }).default ?? ReactDatePicker;

const useStyles = makeStyles(({ palette }) => ({
    label: {
        fontSize: '0.8em',
        color: palette.primary.dark,
    },
    toText: {
        fontSize: '0.8em',
        color: palette.primary.dark,
        margin: '0px 4px',
        display: 'inline',
    },
    datePicker: {
        fontSize: '0.88em',
        color: palette.primary.dark,
        zIndex: 100,
        borderRadius: 5,
        height: 26,
        width: 80,
        border: `0.5px solid ${palette.primary.contrastText}`,
    },
    dateDiv: {
        marginLeft: 45,
    },
}));

interface FilterDateProps {
    label: string;
    name: string;
}

function FilterDate(props: FilterDateProps): React.ReactElement {
    const { label } = props;
    const classes = useStyles();
    const { href: url } = window.location;
    let isModal: boolean = false;
    if (url.includes('details') || url.includes(HOME_ROUTES.INGESTION))
        isModal = true;

    let [dateCreatedFrom, dateCreatedTo, updateFilterValue] = useRepositoryStore(state => [state.dateCreatedFrom, state.dateCreatedTo, state.updateFilterValue]); // eslint-disable-line prefer-const

    const onDate = (name: string, date: string | null | undefined) => {
        // console.log(`onDate ${name}: ${date}`);
        if (date == null) // or undefined
            updateFilterValue(name, null, isModal);
        else {
            const timestamp = Date.parse(date);
            if (!isNaN(timestamp))
                updateFilterValue(name, new Date(timestamp), isModal);
        }
    };

    if (typeof(dateCreatedFrom) === 'string')
        dateCreatedFrom = parseISO(dateCreatedFrom);
    if (typeof(dateCreatedTo) === 'string')
        dateCreatedTo = parseISO(dateCreatedTo);

    return (
        <Box display='flex' alignItems='center' mb={1}>
            <Typography className={classes.label}>{label}</Typography>
            <div className={classes.dateDiv}>
                <DatePicker
                    selected={dateCreatedFrom}
                    onChange={date => onDate('dateCreatedFrom', date)}
                    isClearable
                    title='Date Created From'
                />
                <Typography className={classes.toText}>to</Typography>
                <DatePicker
                    selected={dateCreatedTo}
                    onChange={date => onDate('dateCreatedTo', date)}
                    isClearable
                    title='Date Created To'
                />
            </div>
        </Box>
    );
}

export default FilterDate;